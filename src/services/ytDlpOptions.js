// Use the OS/Python trust store instead of yt-dlp's bundled certifi roots.
// Certificate verification stays enabled, including locally trusted issuers.
export const YT_DLP_TRUST_OPTIONS = Object.freeze(['--compat-options', 'no-certifi']);
