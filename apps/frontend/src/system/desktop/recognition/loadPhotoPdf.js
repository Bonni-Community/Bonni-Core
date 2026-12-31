/** Load the local OCR worker and language data only for a new photo. */
export async function loadPhotoPdf(file, signal) {
  signal.throwIfAborted();
  const load = import.meta.glob("./preparePhotoPdf.js")["./preparePhotoPdf.js"];
  const {preparePhotoPdf} = await load();
  signal.throwIfAborted();
  return preparePhotoPdf(file, signal);
}
