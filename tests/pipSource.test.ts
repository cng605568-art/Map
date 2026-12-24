import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyPictureFile } from "@/components/hud/pipSource";
import { useWarStore } from "@/store/warStore";

let finish: (src: string) => void = () => {};
let fail: (error: Error) => void = () => {};

vi.mock("@/lib/imageFile", () => ({
  isLikelyImageUrl: () => true,
  imageFileToDataUrl: () =>
    new Promise<string>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    }),
}));

const state = () => useWarStore.getState();
const file = new File(["x"], "warsaw.jpg", { type: "image/jpeg" });
const SRC = "data:image/jpeg;base64,AAAA";

function openFirst(): void {
  const [first] = state().keyframes;
  if (!first) throw new Error("There is no keyframe to open.");
  state().setPlayback({ position: 0, status: "stopped" });
  useWarStore.setState({ activeKeyframeId: first.id, scene: first.scene });
}

beforeEach(() => {
  state().newProject();
  state().captureKeyframe();
  state().setDate("Second");
  state().captureKeyframe();
});

describe("a picture that takes a while", () => {
  it("lands on the scene it was added to", async () => {
    const result = applyPictureFile(file, "Warsaw");
    // Other edits to the same scene are no reason to refuse it.
    state().setDate("Third");
    finish(SRC);
    await expect(result).resolves.toBeNull();
    expect(state().scene).toMatchObject({ date: "Third", pip: { src: SRC, caption: "Warsaw" } });
  });

  it.each<[string, () => void, RegExp]>([
    ["another keyframe is opened", openFirst, /another scene/],
    ["the playhead moves", () => state().setPlayback({ position: 0.5, status: "paused" }), /another scene/],
    ["a new project starts", () => state().newProject(), /another scene/],
    ["playback starts", () => state().setPlayback({ status: "playing" }), /playback started/],
  ])("stays out when %s", async (_name, leave, message) => {
    const result = applyPictureFile(file, "");
    leave();
    finish(SRC);
    await expect(result).resolves.toMatch(message);
    expect(state().scene.pip).toBeNull();
  });

  it("explains a picture that cannot be read", async () => {
    const result = applyPictureFile(file, "");
    fail(new Error("Unreadable."));
    await expect(result).resolves.toBe("Unreadable.");
  });
});
