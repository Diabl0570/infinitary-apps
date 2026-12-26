import { z } from "zod";

/**
 * Video generation (docs/video-generation.md): the xAI models a crewmate's
 * `generate_video` may run on, and what one clip may ask for.
 */

/** Settings' two choices; a choice never made is `full`. */
export const VIDEO_MODELS = ["full", "lite"] as const;
export const videoModelSchema = z.enum(VIDEO_MODELS);
export type VideoModel = z.infer<typeof videoModelSchema>;

/** The shapes xAI takes for a clip made from words alone. */
export const VIDEO_SHAPES = [
  "16:9",
  "9:16",
  "1:1",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
  "21:9",
  "5:2",
] as const;
export type VideoShape = (typeof VIDEO_SHAPES)[number];

export const VIDEO_QUALITIES = ["480p", "720p", "1080p"] as const;
export type VideoQuality = (typeof VIDEO_QUALITIES)[number];

export const VIDEO_SECONDS = { least: 1, most: 15, standard: 6 } as const;
