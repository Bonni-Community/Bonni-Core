/** Presentation metadata only: an icon never verifies a file or permits an action. */
const TYPES = Object.freeze({
  pdf: { label: "PDF-Dokument", color: "#ce3e45", badge: "PDF" },
  archive: { label: "Archiv", color: "#bb8130", badge: "ARC" },
  audio: { label: "Audiodatei", color: "#9454c5", badge: "" },
  video: { label: "Videodatei", color: "#457bc8", badge: "" },
  image: { label: "Bilddatei", color: "#278963", badge: "" },
  document: { label: "Textdokument", color: "#3778c8", badge: "DOC" },
  spreadsheet: { label: "Tabellendokument", color: "#278555", badge: "" },
  presentation: { label: "Präsentation", color: "#cd663d", badge: "" },
  text: { label: "Textdatei", color: "#788896", badge: "TXT" },
  code: { label: "Quelltext", color: "#5c6eab", badge: "" },
  executable: { label: "Programm / Installation", color: "#657f9d", badge: "" },
  disk: { label: "Datenträgerabbild", color: "#6e82a0", badge: "" },
  font: { label: "Schriftart", color: "#796391", badge: "Aa" },
  database: { label: "Datenbank", color: "#5e8b88", badge: "" },
  email: { label: "E-Mail-Datei", color: "#4e91b6", badge: "" },
  file: { label: "Datei", color: "#9aa5b2", badge: "" },
});

const EXTENSIONS = Object.freeze({
  pdf: "pdf",
  archive: "zip zipx rar 7z tar gz gzip bz bz2 bzip2 xz zst zstd tgz tbz tbz2 txz tzst lz lzma cab arj ace sit sitx cpio war ear",
  audio: "mp3 wav wave flac aac m4a m4b ogg oga opus wma aif aiff alac mid midi amr ape au",
  video: "mp4 m4v mkv avi mov webm wmv mpg mpeg m2v m2ts mts ts ogv 3gp flv vob",
  image: "jpg jpeg jpe jfif png gif bmp dib webp avif heic heif tiff tif svg svgz ico cur raw dng cr2 cr3 nef arw psd ai eps",
  document: "doc docx docm dot dotx dotm odt ott rtf pages wpd",
  spreadsheet: "xls xlsx xlsm xlsb xlt xltx ods ots csv tsv numbers",
  presentation: "ppt pptx pptm pot potx pps ppsx odp otp key",
  text: "txt log nfo md markdown rst tex srt vtt ass lrc",
  code: "js jsx ts tsx mjs cjs json jsonc xml html htm css scss sass less vue svelte py pyw java class c h cc cpp hpp cs fs go rs rb php sh bash zsh fish bat cmd ps1 psm1 sql yml yaml toml ini cfg conf env properties ipynb dockerfile gitignore",
  executable: "exe msi msix msp msixbundle appx appxbundle com scr apk aab appimage deb rpm pkg dmg jar",
  disk: "iso img vhd vhdx vmdk vdi qcow qcow2 toast",
  font: "ttf otf woff woff2 eot fon",
  database: "db sqlite sqlite3 db3 mdb accdb kdbx",
  email: "eml msg mbox pst ost",
});
const extensionMap = new Map(Object.entries(EXTENSIONS).flatMap(([type, value]) => value.split(" ").map(extension => [extension, type])));
const COMPOUND_ARCHIVE = /\.(tar\.(?:gz|bz2|xz|zst|lz|lzma))$/i;

function normalizedName(value) {
  return typeof value === "string" ? value.split(/[\\/]/).at(-1).trim().toLowerCase() : "";
}

function extensionInfo(value) {
  const name = normalizedName(value);
  const compound = COMPOUND_ARCHIVE.exec(name);
  if (compound) return { id: "archive", extension: compound[1] };
  if (["dockerfile", ".gitignore", ".dockerignore", ".env"].includes(name)) return { id: "code", extension: name.replace(/^\./, "") };
  const extension = /\.([a-z0-9]{1,14})$/i.exec(name)?.[1];
  const id = extensionMap.get(extension);
  return id ? { id, extension } : null;
}

function mimeInfo(value) {
  const mime = typeof value === "string" ? value.toLowerCase().split(";", 1)[0].trim() : "";
  if (mime === "application/pdf") return { id: "pdf", extension: "pdf" };
  if (/^(?:audio\/)/.test(mime)) return { id: "audio", extension: "" };
  if (/^(?:video\/)/.test(mime)) return { id: "video", extension: "" };
  if (/^(?:image\/)/.test(mime)) return { id: "image", extension: "" };
  if (/(?:x-msdownload|x-msdos-program|x-msi|x-dosexec|vnd\.microsoft\.portable-executable|vnd\.android\.package-archive)/.test(mime)) return { id: "executable", extension: "" };
  if (/(?:zip|rar|7z-compressed|x-tar|gzip|bzip|xz|zstd|compressed|archive)/.test(mime)) return { id: "archive", extension: mime.includes("rar") ? "rar" : mime.includes("7z") ? "7z" : mime.includes("zip") && !mime.includes("gzip") ? "zip" : "" };
  if (/(?:wordprocessingml|msword|opendocument\.text|application\/rtf)/.test(mime)) return { id: "document", extension: "" };
  if (/(?:spreadsheetml|ms-excel|opendocument\.spreadsheet|text\/(?:csv|tab-separated-values))/.test(mime)) return { id: "spreadsheet", extension: "" };
  if (/(?:presentationml|ms-powerpoint|opendocument\.presentation)/.test(mime)) return { id: "presentation", extension: "" };
  if (/(?:javascript|typescript|json|xml|text\/(?:html|css|x-python|x-shellscript))/.test(mime)) return { id: "code", extension: "" };
  if (/(?:x-iso9660-image|x-raw-disk-image|vnd\.efi\.iso)/.test(mime)) return { id: "disk", extension: "" };
  if (/^(?:font\/)|(?:font-woff|x-font-|vnd\.ms-fontobject)/.test(mime)) return { id: "font", extension: "" };
  if (/(?:sqlite|x-msaccess)/.test(mime)) return { id: "database", extension: "" };
  if (/^message\/rfc822$|vnd\.ms-outlook/.test(mime)) return { id: "email", extension: "" };
  if (mime.startsWith("text/")) return { id: "text", extension: "" };
  return null;
}

export function getFileTypeInfo(value = {}) {
  const { name, originalName, mimeType } = value && typeof value === "object" ? value : {};
  const detected = extensionInfo(name) || extensionInfo(originalName) || mimeInfo(mimeType) || { id: "file", extension: "" };
  const info = TYPES[detected.id];
  let badge = info.badge;
  if (detected.id === "archive" && detected.extension) {
    badge = detected.extension.startsWith("tar.") ? "TAR" : ({ zip: "ZIP", zipx: "ZIP", rar: "RAR", "7z": "7Z", tar: "TAR", tgz: "TGZ", bz2: "BZ2", gz: "GZ", xz: "XZ" })[detected.extension] || "ARC";
  }
  return { ...detected, ...info, badge };
}

export const detectFileType = value => getFileTypeInfo(value).id;
