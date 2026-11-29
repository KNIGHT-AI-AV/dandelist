import type { Recorder, RecorderOptions } from "./recorder-types";

/** Voice is off. Never load a recording module or ask iOS for a permission whose plist key is absent. */
export function useRecorder(_options: RecorderOptions): Recorder {
  return { supported: false, listening: false, levels: [], elapsedMs: 0, start: async () => {}, stop: () => {}, cancel: () => {} };
}
