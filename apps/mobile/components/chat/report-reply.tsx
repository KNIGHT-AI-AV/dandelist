import { reportReply } from "../help";
import { QuietButton } from "../lux";
import type { ReportedReply } from "../../lib/help-sheet";

/** Reuse Settings' existing report label and the Help confirmation sheet. */
export function ReportReply({ reply }: { reply: ReportedReply }) {
  return <QuietButton label="Report a problem" onPress={() => reportReply(reply)} />;
}
