import assert from "node:assert/strict";
import { test } from "node:test";
import { detectFileType, getFileTypeInfo } from "../src/system/desktop/views/file-storage/fileTypeIcons.js";

test("file icons distinguish everyday formats including compound archives and case-insensitive suffixes", () => {
  const cases = { "Report.PDF": "pdf", "Backup.zip": "archive", "Backup.RAR": "archive", "Backup.7z": "archive", "Backup.tar.gz": "archive", "Song.flac": "audio", "Clip.mkv": "video", "Photo.heic": "image", "Letter.docx": "document", "Budget.xlsx": "spreadsheet", "Slides.odp": "presentation", "Notes.txt": "text", "Config.json": "code", "Setup.msi": "executable", "Disk.iso": "disk", "Typeface.woff2": "font", "Data.sqlite": "database", "Letter.eml": "email" };
  for (const [name, expected] of Object.entries(cases)) assert.equal(detectFileType({ name }), expected, name);
  assert.equal(getFileTypeInfo({ name: "Backup.tar.gz" }).badge, "TAR");
  assert.equal(getFileTypeInfo({ name: "Backup.RAR" }).badge, "RAR");
  assert.equal(getFileTypeInfo({ name: "Backup.zip" }).badge, "ZIP");
});

test("aliases without extensions retain original filename or MIME-only file presentation", () => {
  assert.equal(detectFileType({ name: "Rechnung", originalName: "rechnung.pdf" }), "pdf");
  assert.equal(detectFileType({ name: "Music", mimeType: "audio/mpeg" }), "audio");
  assert.equal(detectFileType({ name: "Sheet", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "spreadsheet");
  assert.equal(detectFileType({ name: "Document", mimeType: "application/pdf; charset=binary" }), "pdf");
  assert.equal(detectFileType({ name: "mail", mimeType: "message/rfc822" }), "email");
  assert.equal(detectFileType({ name: "Installer", mimeType: "application/vnd.android.package-archive" }), "executable");
});

test("unknown and malformed metadata keep a generic icon; double suffixes do not disguise an executable", () => {
  assert.equal(detectFileType({ name: "photo.jpg.exe", mimeType: "image/jpeg" }), "executable");
  assert.equal(detectFileType({ name: "file.unrecognized", mimeType: "application/octet-stream" }), "file");
  assert.equal(detectFileType({ name: null, originalName: {}, mimeType: [] }), "file");
  assert.equal(detectFileType(), "file");
  assert.equal(detectFileType(null), "file");
  assert.equal(getFileTypeInfo({ name: "unknown" }).label, "Datei");
});
