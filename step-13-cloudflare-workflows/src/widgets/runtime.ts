import { App, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";

export async function connectWidget(app: App): Promise<void> {
  const applyContext = (context: ReturnType<App["getHostContext"]>) => {
    document.documentElement.classList.toggle("dark", context?.theme === "dark");
    if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  };
  app.onhostcontextchanged = applyContext;
  await app.connect();
  applyContext(app.getHostContext());
}
