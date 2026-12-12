import { JSDOM } from "jsdom";

// jsdom does not load srcdoc or generate trusted keystrokes. Run the frame
// from the synthetic test page and call its input listener as the browser would.
export function editorFrame(frame: HTMLIFrameElement) {
  const source = frame.contentWindow;
  if (!source) throw Error("No document window");
  let input: EventListener | undefined;
  const dom = new JSDOM(frame.srcdoc, {
    runScripts: "dangerously",
    beforeParse(child) {
      const add = child.document.addEventListener.bind(child.document);
      child.document.addEventListener = (...args: Parameters<Document["addEventListener"]>) => {
        const [type, listener] = args;
        if (type === "input" && typeof listener === "function") input = listener;
        add(...args);
      };
      child.postMessage = (data: unknown) => {
        window.dispatchEvent(new MessageEvent("message", { source, data }));
      };
    },
  });
  const child = dom.window;
  source.postMessage = (data: unknown) => {
    child.dispatchEvent(
      new child.MessageEvent("message", { source: child as unknown as Window, data }),
    );
  };
  return {
    type(index: number, text: string) {
      const target = child.document.querySelectorAll("p")[index];
      if (!target || !input) throw Error("Missing editable paragraph or listener");
      target.textContent = text;
      input.call(child.document, { target, isTrusted: true } as unknown as Event);
    },
    close: () => child.close(),
  };
}
