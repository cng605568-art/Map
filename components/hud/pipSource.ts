import { imageFileToDataUrl, isLikelyImageUrl } from "@/lib/imageFile";
import { useWarStore } from "@/store/warStore";
import type { PipMedia } from "@/types/war";

/** Resolves once the picture can be painted without a flash. */
export function decodeImage(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    // decode() refuses some pictures that render fine, so only load errors count.
    image.onload = () => {
      image.decode().then(resolve, () => resolve());
    };
    image.onerror = () => reject(new Error("The image failed to load."));
    image.src = src;
  });
}

/**
 * Pictures take a moment to load, and by then another scene may be on stage.
 * Remembers this one, and returns how to put the picture there and nowhere else.
 */
function claimScene(): (pip: PipMedia) => string | null {
  const { projectEpoch, activeKeyframeId, playback } = useWarStore.getState();
  return (pip) => {
    const now = useWarStore.getState();
    if (now.playback.status === "playing") {
      return "The picture was not added, because playback started. Pause and add it again.";
    }
    if (
      now.projectEpoch !== projectEpoch ||
      now.activeKeyframeId !== activeKeyframeId ||
      now.playback.position !== playback.position
    ) {
      return "The picture was not added, because you moved to another scene. Go back and add it again.";
    }
    now.setPip(pip);
    return null;
  };
}

/** Sets the scene's picture. Resolves to a message to show, or null on success. */
export async function applyPictureFile(file: File, caption: string): Promise<string | null> {
  const place = claimScene();
  try {
    return place({ src: await imageFileToDataUrl(file), caption });
  } catch (error) {
    return error instanceof Error ? error.message : "That picture could not be read.";
  }
}

/** Same as `applyPictureFile`, for a link. The link is tried before it is kept. */
export async function applyPictureUrl(text: string, caption: string): Promise<string | null> {
  const place = claimScene();
  const src = text.trim();
  if (!isLikelyImageUrl(src)) return "Paste a link that starts with http:// or https://";
  try {
    await decodeImage(src);
  } catch {
    return "That link did not open as a picture. Save the picture, then choose the file.";
  }
  return place({ src, caption });
}

/** The picture in a drop or paste: a file if there is one, otherwise a link. */
export function pictureFromTransfer(data: DataTransfer): File | string | null {
  const files = [...data.files];
  const file = files.find((f) => f.type.startsWith("image/")) ?? files[0];
  if (file) return file;
  const text = (data.getData("text/uri-list") || data.getData("text/plain")).trim();
  const link = text.split(/\r?\n/).find((line) => !line.startsWith("#")) ?? "";
  return isLikelyImageUrl(link) ? link : null;
}

export function applyPicture(picture: File | string, caption: string): Promise<string | null> {
  return typeof picture === "string"
    ? applyPictureUrl(picture, caption)
    : applyPictureFile(picture, caption);
}

/** Whether a drag could end in a picture, judged before the browser reveals its content. */
export function dragCarriesPicture(data: DataTransfer | null): boolean {
  if (!data) return false;
  const files = [...data.items].filter((item) => item.kind === "file");
  if (files.length > 0) return files.some((f) => f.type === "" || f.type.startsWith("image/"));
  return data.types.includes("Files") || data.types.includes("text/uri-list");
}
