import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("../help", () => ({ reportReply: h.report }));
vi.mock("../lux", () => ({ QuietButton: "QuietButton" }));
import { ReportReply } from "./report-reply";
it("MG0197 reply report action forwards the selected reply to Help using existing copy", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const reply = { id: "f3", sessionId: null, text: "Synthetic response" };
  let root!: ReturnType<typeof create>;
  act(() => { root = create(createElement(ReportReply, { reply })); });
  const button = root.root.findByType("QuietButton" as never);
  expect(button.props.label).toBe("Report a problem");
  act(() => button.props.onPress());
  expect(h.report).toHaveBeenCalledWith(reply);
  act(() => root.unmount());
});
