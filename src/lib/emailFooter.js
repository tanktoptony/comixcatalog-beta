export const INSTAGRAM_FOLLOW_URL = "https://www.instagram.com/comixcatalog?utm_source=email&utm_medium=footer&utm_campaign=follow";
export const YOUTUBE_FOLLOW_URL = "https://www.youtube.com/@comixcatalog?sub_confirmation=1&utm_source=email&utm_medium=footer&utm_campaign=follow";

export function socialFollowHtml() {
  return `Follow <strong>@comixcatalog</strong> on <a href="${INSTAGRAM_FOLLOW_URL}" style="color:#666">Instagram</a> and <a href="${YOUTUBE_FOLLOW_URL}" style="color:#666">YouTube</a>`;
}

export function socialFollowText() {
  return `Follow @comixcatalog on Instagram: ${INSTAGRAM_FOLLOW_URL} and YouTube: ${YOUTUBE_FOLLOW_URL}`;
}
