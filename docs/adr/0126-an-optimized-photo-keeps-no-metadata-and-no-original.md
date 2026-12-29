# An optimized photo keeps no metadata and no original

When photo optimization shrinks a respondent's photo, only the optimized copy is uploaded. It keeps none of the original photo's metadata (capture time, location, camera details), and the original photo is not kept anywhere. Redrawing a photo drops its metadata in every browser, so stripping costs nothing. Keeping the original would mean uploading both files, which brings back the slow uploads optimization exists to fix.

## Considered Options

- **Copy the original's whole EXIF block into the new file**: rejected. It works only for JPEG sources (HEIC would still lose it) and carries location along, which is a privacy cost.
- **Keep capture time only, written into the file** (what PR #10633 did): rejected. It needs a metadata reader and writer in the respondent's browser, most of that PR's size.
- **Send capture time next to the answer**: rejected. A File Upload answer is a list of file URLs; adding data beside it changes the API, exports and the Hub.
- **Keep originals as well**: rejected, see above.

Location is weak evidence anyway: iOS drops it from camera shots taken through a file input, and from library photos unless the respondent opts in through the picker (iOS 17+). Every response already records when it was submitted.

## Consequences

- Lost metadata and originals can't be recovered. The File Upload setting says so, and authors who need them leave optimization off.
- When optimization fails, saves nothing or is skipped (PNG, GIF, or a question that allows neither `.jpg` nor `.jpeg`), the original photo is uploaded with all its metadata, as before. One question's answers can mix both.
- Photos already stored are never re-processed, and turning the setting off restores nothing.
