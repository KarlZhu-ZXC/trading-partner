import type { AgentImageAttachment, AgentImageInput } from "./agent-api";
import { authenticatedFetch } from "./api";

const AGENT_IMAGE_MAX_BYTES = 2_000_000;
export const AGENT_IMAGE_MAX_COUNT = 4;
export const AGENT_IMAGE_MAX_TOTAL_BYTES = 4_000_000;
export const AGENT_IMAGE_MEDIA_TYPES = new Set(["image/png", "image/jpeg"]);

export type ComposerImage = AgentImageInput & {
  id: string;
  media_type: "image/png" | "image/jpeg";
  byte_size: number;
};

export function readImageFile(file: File): Promise<ComposerImage> {
  if (!AGENT_IMAGE_MEDIA_TYPES.has(file.type)) {
    return Promise.reject(new Error("Only PNG and JPEG images are supported."));
  }
  if (file.size < 1 || file.size > AGENT_IMAGE_MAX_BYTES) {
    return Promise.reject(new Error("Each image must be 2 MB or smaller."));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Unable to read this image."));
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Unable to read this image."));
        return;
      }
      resolve({
        id: crypto.randomUUID(),
        data_url: reader.result,
        name: file.name || null,
        media_type: file.type as ComposerImage["media_type"],
        byte_size: file.size,
      });
    };
    reader.readAsDataURL(file);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Unable to read this image."));
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Unable to read this image."));
    };
    reader.readAsDataURL(blob);
  });
}

export async function restoreImageAttachment(attachment: AgentImageAttachment): Promise<ComposerImage> {
  const response = await authenticatedFetch(attachment.url);
  if (!response.ok) throw new Error("Unable to reload the attached image.");
  const blob = await response.blob();
  if (blob.type !== attachment.media_type || blob.size > AGENT_IMAGE_MAX_BYTES) {
    throw new Error("The attached image is no longer available.");
  }
  return {
    id: crypto.randomUUID(),
    data_url: await blobToDataUrl(blob),
    name: attachment.original_name,
    media_type: attachment.media_type,
    byte_size: blob.size,
  };
}
