import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
vi.mock("expo-audio", () => { throw Error("Disabled recording must never load expo-audio"); });
import { useRecorder } from "./use-recorder";
import { useRecorder as webRecorder } from "./use-recorder.web";

it("MG0197 removes both plugin microphone declarations and blocks merged Android recording permission", () => {
  const config = JSON.parse(readFileSync(resolve(__dirname, "../../app.json"), "utf8")).expo;
  for (const name of ["expo-audio", "expo-image-picker"]) {
    const options = config.plugins.find((p: unknown[]) => Array.isArray(p) && p[0] === name)[1];
    expect(options.microphonePermission).toBe(false);
    if (name === "expo-audio") expect(options.recordAudioAndroid).toBe(false);
  }
  expect(config.android.blockedPermissions).toContain("android.permission.RECORD_AUDIO");
});

it("blocks unused Android overlay, dump and biometric permissions from dependency manifests", () => {
  const config = JSON.parse(readFileSync(resolve(__dirname, "../../app.json"), "utf8")).expo;
  expect(config.android.blockedPermissions).toEqual(expect.arrayContaining([
    "android.permission.SYSTEM_ALERT_WINDOW",
    "android.permission.DUMP",
    "android.permission.USE_BIOMETRIC",
    "android.permission.USE_FINGERPRINT",
  ]));
});

it("MG0197 direct native and web recorder callers cannot request recording or deliver clips", async () => {
  const getUserMedia = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const onClip = vi.fn(), onError = vi.fn();
  for (const hook of [useRecorder, webRecorder]) {
    const recorder = hook({ onClip, onError });
    expect(recorder.supported).toBe(false);
    await recorder.start(); recorder.stop(); recorder.cancel();
    expect(recorder.listening).toBe(false);
  }
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(onClip).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
