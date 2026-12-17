declare module "virtual:git-nav/demo-backend" {
  const backend: import("@workspace/ipc/commands").DemoBackend
  export default backend
}
