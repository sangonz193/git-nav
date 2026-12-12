use ts_rs::TS;

#[derive(TS)]
#[allow(dead_code)]
pub(crate) struct Command<Args, Response> {
    #[ts(inline)]
    args: Args,
    result: Response,
}

#[derive(TS)]
#[allow(dead_code)]
pub(crate) struct StreamCommand<Args, Response, Event> {
    #[ts(inline)]
    args: Args,
    result: Response,
    event: Event,
}
