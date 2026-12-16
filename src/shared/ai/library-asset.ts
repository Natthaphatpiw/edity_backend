import type { MediaAsset } from "../editor/types";
import type { LibraryItem } from "../library/catalog";

/** Same as editor/media.libraryAsset but without browser-only imports. */
export function libraryAssetFromItem(item: LibraryItem): MediaAsset {
  return {
    id: `lib_${item.id}`,
    kind: "audio",
    name: item.label,
    url: item.url,
    duration: item.duration,
    hasAudio: true,
    source: "library",
    libraryId: item.id,
  };
}
