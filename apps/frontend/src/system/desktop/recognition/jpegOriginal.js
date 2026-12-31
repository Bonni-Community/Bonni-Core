// EXIF orientation expressed in PDF's bottom-left unit square. Rotation and
// reflection happen on the page so the JPEG stream itself can remain intact.
const transforms = [
  [ 1, 0, 0, 1,0,0], [-1, 0, 0, 1,1,0],
  [-1, 0, 0,-1,1,1], [ 1, 0, 0,-1,0,1],
  [ 0,-1,-1, 0,1,1], [ 0,-1, 1, 0,0,1],
  [ 0, 1, 1, 0,0,0], [ 0, 1,-1, 0,1,0],
];

function matches(view, start, text) {
  if (start + text.length > view.byteLength) return false;
  for (let i = 0; i < text.length; i++) {
    if (view.getUint8(start + i) !== text.charCodeAt(i)) return false;
  }
  return true;
}

function section(view, start, size) {
  return new DataView(view.buffer, view.byteOffset + start, size);
}

// All offsets are relative to the bounded TIFF payload of this APP1 marker.
// Never follow thumbnail or maker-note pointers.
function exifOrientation(app) {
  if (app.byteLength < 14 || app.getUint16(4) !== 0) return null;
  const tiff = section(app, 6, app.byteLength - 6);
  const order = tiff.getUint16(0);
  const le = order === 0x4949;
  if ((!le && order !== 0x4d4d) || tiff.getUint16(2, le) !== 42) return null;
  const dir = tiff.getUint32(4, le);
  if (dir < 8 || dir + 2 > tiff.byteLength) return null;
  const count = tiff.getUint16(dir, le);
  if (dir + 2 + count * 12 + 4 > tiff.byteLength) return null;
  let orientation;
  for (let index = 0; index < count; index++) {
    const p = dir + 2 + index * 12;
    if (tiff.getUint16(p, le) !== 0x0112) continue;
    if (orientation !== undefined || tiff.getUint16(p + 2, le) !== 3 ||
        tiff.getUint32(p + 4, le) !== 1) return null;
    orientation = tiff.getUint16(p + 8, le);
    if (orientation < 1 || orientation > 8) return null;
  }
  return orientation ?? 1;
}

// Ordinary one-part sRGB profiles are suitable for DeviceRGB. Other colour
// spaces need the browser's colour-managed, full-resolution raster path.
function sRGB(app) {
  if (!matches(app, 0, "ICC_PROFILE\0\x01\x01") || app.byteLength < 146) return false;
  const profile = section(app, 14, app.byteLength - 14);
  if (profile.getUint32(0) !== profile.byteLength || !matches(profile, 36, "acsp") ||
      !matches(profile, 16, "RGB ")) return false;
  const tags = profile.getUint32(128);
  if (132 + tags * 12 > profile.byteLength) return false;
  for (let i = 0; i < tags; i++) {
    const p = 132 + i * 12;
    if (!matches(profile, p, "desc")) continue;
    const start = profile.getUint32(p + 4), size = profile.getUint32(p + 8);
    if (start < 132 + tags * 12 || size < 12 || start + size > profile.byteLength) return false;
    const desc = section(profile, start, size);
    if (matches(desc, 0, "desc")) {
      const length = desc.getUint32(8);
      return length >= 5 && 12 + length <= size && matches(desc, 12, "sRGB");
    }
    if (matches(desc, 0, "mluc") && size >= 28 && desc.getUint32(8) >= 1 && desc.getUint32(12) === 12) {
      const offset = desc.getUint32(24), length = desc.getUint32(20);
      return offset >= 16 + 12 * desc.getUint32(8) && length >= 8 && offset + length <= size &&
        matches(desc, offset, "\0s\0R\0G\0B");
    }
    return false;
  }
  return false;
}

/** Inspect a previously decoded JPEG before using PDF /DCTDecode. A partial,
 * ambiguous or unsupported header selects the lossless raster fallback. */
export function jpegOriginal(header, width, height) {
  if (!(header instanceof DataView) || header.byteLength < 4 || header.getUint16(0) !== 0xffd8 ||
      !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return null;
  let offset = 2, components = 0, orientation = 1, exif = false, profile = false;
  while (offset < header.byteLength) {
    if (header.getUint8(offset++) !== 0xff) return null;
    while (offset < header.byteLength && header.getUint8(offset) === 0xff) offset++;
    if (offset + 3 > header.byteLength) return null;
    const marker = header.getUint8(offset++);
    const length = header.getUint16(offset);
    if (length < 2 || offset + length > header.byteLength) return null;
    const data = section(header, offset + 2, length - 2);
    offset += length;
    if (marker === 0xda) {
      if (!components || data.byteLength < 6 || (profile && components !== 3)) return null;
      const channels = data.getUint8(0);
      if (!channels || channels > components || data.byteLength !== 4 + 2 * channels) return null;
      return {orientation, space:components === 3 ? "DeviceRGB" : "DeviceGray", matrix:[...transforms[orientation - 1]]};
    }
    if (marker === 0xe1 && matches(data, 0, "Exif")) {
      if (exif) return null;
      exif = true;
      orientation = exifOrientation(data);
      if (orientation === null) return null;
    } else if (marker === 0xe2 && matches(data, 0, "ICC_PROFILE")) {
      if (profile || !sRGB(data)) return null;
      profile = true;
    } else if (marker === 0xee && matches(data, 0, "Adobe")) {
      if (data.byteLength < 12 || data.getUint8(11) !== 1) return null;
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (components || data.byteLength < 6 || data.getUint8(0) !== 8 ||
          data.getUint16(1) !== height || data.getUint16(3) !== width) return null;
      components = data.getUint8(5);
      if (![1,3].includes(components) || data.byteLength !== 6 + 3 * components) return null;
      if (components === 3 && (data.getUint8(6) !== 1 || data.getUint8(9) !== 2 || data.getUint8(12) !== 3)) return null;
    } else if (!(marker >= 0xe0 && marker <= 0xef) && ![0xc4,0xdb,0xdd,0xfe].includes(marker)) {
      return null;
    }
  }
  return null;
}
