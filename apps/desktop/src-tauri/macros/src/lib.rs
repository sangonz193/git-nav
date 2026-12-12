use proc_macro::TokenStream;
use quote::{format_ident, quote};
use syn::{parse_macro_input, FnArg, GenericArgument, ItemFn, Pat, PathArguments, ReturnType, Type};

/// Derives an HTTP handler from a Tauri command.
///
/// The argument struct is built from the command's own parameter list, so the JSON the browser
/// sends and the JSON the webview sends are the same shape by construction. Renaming a parameter
/// moves both at once instead of leaving the two transports disagreeing.
///
/// Place it above `#[tauri::command]` so the signature is still intact when this runs.
#[proc_macro_attribute]
pub fn http_command(_attribute: TokenStream, item: TokenStream) -> TokenStream {
    command(parse_macro_input!(item as ItemFn), true, None)
}

#[proc_macro_attribute]
pub fn ipc_command(attribute: TokenStream, item: TokenStream) -> TokenStream {
    let args = if attribute.is_empty() { None } else { Some(parse_macro_input!(attribute as Type)) };
    command(parse_macro_input!(item as ItemFn), false, args)
}

fn command(function: ItemFn, http: bool, args: Option<Type>) -> TokenStream {
    let name = &function.sig.ident;
    let mut fields = Vec::new();
    let mut arguments = Vec::new();
    let mut event = None;
    for input in &function.sig.inputs {
        let FnArg::Typed(typed) = input else { continue };
        let Pat::Ident(pattern) = &*typed.pat else { continue };
        let field = &pattern.ident;
        let field_type = &typed.ty;
        if let Some(segment) = last_segment(field_type) {
            match segment.ident.to_string().as_str() {
                "AppHandle" | "WebviewWindow" | "State" => continue,
                "Channel" => {
                    event = first_type_argument(segment);
                    continue;
                }
                _ => {}
            }
        }
        fields.push(quote! { pub #field: #field_type });
        arguments.push(quote! { args.#field });
    }

    let output = match &function.sig.output {
        ReturnType::Default => &syn::parse_quote! { () },
        ReturnType::Type(_, kind) => kind.as_ref(),
    };
    let result = last_segment(output)
        .filter(|segment| segment.ident == "Result")
        .and_then(first_type_argument);
    let response = result.unwrap_or(output);
    let args_type = format_ident!("__{}_args", name);
    let handler = format_ident!("__http_{}", name);
    let args_derive = if http { quote! { #[derive(serde::Deserialize)] #[serde(rename_all = "camelCase")] } } else { quote! { #[cfg(test)] #[ts(rename_all = "camelCase")] } };

    let http_handler = http.then(|| {
        // A command that cannot fail still has to reach `blocking`, which speaks in `Result`.
        let call = match (function.sig.asyncness.is_some(), result.is_some()) {
            (true, true) => quote! { #name(#(#arguments),*).await? },
            (true, false) => quote! { #name(#(#arguments),*).await },
            (false, true) => quote! { crate::server::blocking(move || #name(#(#arguments),*)).await? },
            (false, false) => {
                quote! { crate::server::blocking(move || Ok(#name(#(#arguments),*))).await? }
            }
        };
        quote! {
            pub(crate) async fn #handler(
                axum::Json(args): axum::Json<#args_type>,
            ) -> crate::server::CommandResult {
                crate::server::ok(#call)
            }
        }
    });
    let contract_args = args
        .as_ref()
        .map_or_else(|| quote! { #args_type }, |args| quote! { #args });
    let contract = match event {
        Some(event) => quote! { crate::ipc::StreamCommand<#contract_args, #response, #event> },
        None => quote! { crate::ipc::Command<#contract_args, #response> },
    };

    quote! {
        #function

        #[cfg_attr(test, derive(ts_rs::TS))]
        #args_derive
        #[cfg_attr(test, ts(optional_fields = nullable))]
        #[allow(non_camel_case_types, dead_code)]
        pub struct #args_type {
            #(#fields),*
        }

        #[cfg(test)]
        pub(crate) mod #name {
            use super::*;
            pub(crate) type Contract = #contract;
        }

        #http_handler
    }
    .into()
}

fn last_segment(kind: &Type) -> Option<&syn::PathSegment> {
    let Type::Path(path) = kind else { return None };
    path.path.segments.last()
}

fn first_type_argument(segment: &syn::PathSegment) -> Option<&Type> {
    let PathArguments::AngleBracketed(arguments) = &segment.arguments else { return None };
    match arguments.args.first()? {
        GenericArgument::Type(kind) => Some(kind),
        _ => None,
    }
}
