# MediaFiles: API and internals

For developers and agents working with the module. Install, setup and frontend examples are in [README.md](README.md).

## Data model

A video is two files in the page's files directory (`$page->filesManager->path`):

| File | Example | Role |
|---|---|---|
| Poster | `example_video-poster.jpg` | A normal `Pageimage` in the image field. Holds the description, custom fields, sort order and the link. |
| Video | `example.mp4` | A plain file next to it. Not part of the field value. |

The link is stored **only on the poster**, in `filedata()`. Filenames never pair poster and video, except for 0.9.x content (see [Upgrading](#from-09x)).

| Key | Type | Example |
|---|---|---|
| `video` | string | `"example.mp4"` |
| `videoFilename` | string | `"example.mp4"` |
| `videoBasename` | string | `"example"` |
| `videoExt` | string | `"mp4"` (`mp4`, `webm` or `ogv`) |
| `videoFilesize` | int | `1234567` |
| `videoFilesizeStr` | string | `"1.2 MB"` |
| `videoType` | string | `"video/mp4"` (`video/mp4`, `video/webm` or `video/ogg`) |

All keys are written together on upload and rename. `video` and `videoFilename` are always equal. Size keys reflect the file at that moment. Posters from the admin are jpg, posters added with `addVideo()` can also be png. Their name ends in `_video-poster` plus, after a rename or frame change, `-<base36 time>`.

### Telling videos from images

```php
$video = (string) $img->filedata('video');   // '' for normal images
```

This works with or without the module. Inside the admin or a module, `$modules->get('MediaFiles')->getVideo($img)` returns the same, but also checks that the file exists and resolves unsaved 0.9.x posters by name.

### Adding a video from code

```php
$page->of(false);
$poster = $modules->get('MediaFiles')->addVideo($page->gallery, '/path/to/example.mp4', '/path/to/example-frame.jpg');
$poster->description = 'A short description';   // or custom fields: $poster->setFieldValue('image_alt', '…')
$page->save('gallery');
```

`addVideo(Pageimages $images, string $videoFile, string $posterFile): Pageimage` copies the video next to the field's files, adds the poster, writes all filedata keys and returns the poster. Save the page afterwards.

- The video name is sanitized like an uploaded file (`My Video.mp4` → `my_video.mp4`) and gets `-1`, `-2`… if taken. The poster is named `<video>_video-poster.jpg` (or `.png`).
- Throws a `WireException` if the field doesn't allow the video's extension, a file is missing, or the poster isn't a jpg or png.
- The poster must be a jpg or png. PHP can't take a frame from a video without ffmpeg; if you have none, use any image and let an editor pick a frame later with "Set current frame as poster".

**This is the only part of the module your code depends on.** If the module is uninstalled, `$modules->get('MediaFiles')` returns `null` and the call fails. Use it in imports and migrations, not in templates that show content: those should only read `filedata()`, which keeps working without the module.

Deleting the poster from code (`$page->gallery->delete($poster)`, `deleteAll()`, replacing a single-image value) deletes the video once the page is saved, because the module is autoload.

## Admin flow

### Upload

1. A capture-phase listener on document `drop` and `change` (`MediaFiles.js`) replaces each video in the file list with a grey placeholder jpg named `<video>_video-poster.jpg`, at the same position. The placeholder and every captured frame are sized to the field's min/max width, height and megapixels (`data-mf-dims`), so core accepts them and frames don't bypass the limits. It runs before core's own handler reads the list, so core uploads everything natively: drop position, order, progress, errors, client-side resize.
2. When core has added the poster tile (`.InputfieldImageEdit__name` matches), the JS extracts a frame at 0.5 s and posts it to `?mediafiles=poster`, then streams the video to `?mediafiles=video`.
3. The server saves the video with `WireUpload`, writes the filedata keys on that exact poster and saves the field quietly.

**Replacing an item:** a file dropped onto an open item's image or video replaces that item, as core does for images. Core picks the item to replace on `dragenter` of the panel image (`.InputfieldImageEdit__imagewrapper img`), which the video player covers: the drop listener triggers that `dragenter` itself. Core then uploads with `X-REPLACENAME`, puts the new tile in place of the old one and shows the old item's name, so new tiles are matched by their image URL (`data-original`) too. On save, core deletes the replaced file (its video is queued as usual).

Videos that don't decode in the browser (e.g. HEVC in Chrome) keep the grey poster. On a failed video upload, the error is shown and the poster's delete box is checked.

### Endpoints

Both are a before-hook on `ProcessPageEdit::execute`, selected by `?mediafiles=`, and posted to the edit URL of the page that owns the field (a repeater item's own `data-editUrl`). They return JSON (`{error}` on failure).

| Action | Request | Returns |
|---|---|---|
| `video` | Raw body; headers `X-FILENAME`, `X-MF-FIELD`, `X-MF-POSTER`, CSRF token | `{video, url}` |
| `poster` | Multipart: `mf_field`, `mf_poster`, `file`, CSRF token | `{url}` |

Checks, in order: CSRF token; field exists on the page (repeater suffix `_repeater<id>` stripped), is an image field and allows a video extension; `$page->editable($field)`; the poster exists in the field. Then:

- `video`: the poster has no video yet; size ≤ limit; extension among the field's video extensions; no overwrite, lowercase name.
- `poster`: the image is a linked poster or a new placeholder (marker in its name, no video yet); the upload is a real image of the poster's type (`getimagesize`; the browser captures the frame as jpg, png or webp to match the poster). Variations are removed and `Pageimage::replaceFile()` swaps the file.

### Rename

Core's hidden input `rename_<inputfieldname>_<hash>` is filled when the editor clicks the name (the JS shows the video name there). A before-hook on `InputfieldFile::processInputFile`:

1. renames the video file to the sanitized name (`cleanBasename()`, `-n` if taken) and rewrites the filedata keys;
2. sets the input to `<videobase>_video-poster-<base36 time>`, which core then applies to the poster.

"Set current frame as poster" fills the same input with the current video name, so the poster gets a fresh filename (no cached copy) while the video keeps its name.

### Delete

- `Pagefiles::delete` (after): queues the video file (deletes from code and the delete checkbox).
- `InputfieldFile::processInput` (before/after): notes the field's posters with videos (by object, since core may rename a poster meanwhile), and queues the videos of posters that are gone afterwards. This catches core removing a file without `delete()`, as single-image fields do when a new file replaces the old one.
- `Pages::saved` / `Pages::savedField` (after): unlinks the queued files.
- `InputfieldFile::processInputDeleteFile` (after): adds a core-style "Deleted file: …" notice for the video (URL in debug mode, name otherwise).
- New files: core copies all filedata from a replaced file to the new one (single-image fields, overwrite mode, and `renderItem()` for a file dropped onto an open item). `InputfieldFile::fileAdded` (before) and `InputfieldImage::renderItem` (after, on replace uploads) remove the video keys, because a new file never has a video yet. Custom fields like alt text are kept, as in core.
- Replaced item: core queues a rename of the new file to the replaced file's name (`Pagefiles::rename()`, applied after the page is saved). `InputfieldFile::processInputFile` (after) cancels it for posters, so they keep their own `<video>_video-poster` name and browsers don't show the replaced item's cached image.
- Orphans: each video the module writes is recorded in WireCache (`MediaFiles.uploads`, page id → name → time). When the page is edited, recorded videos that no poster references and that are older than 10 minutes are removed (e.g. a poster upload that core discarded). Other files are never touched.

### Videos-only fields

Posters uploaded in the admin are always jpg. If a video-enabled field doesn't list jpg, `allowPosterJpg()` adds it to the inputfield (not the field) on render and on `processInput`, and marks it `mfPosterJpgOnly`. Then:

- Browser: other jpgs are refused before upload with core's `bad-ext` message, using the field's extensions without jpg.
- Server: `processInputAddFile` (before) deletes and refuses jpgs not named `*_video-poster(-n).jpg`. Core sends ajax upload errors through a protected method, so this check is a safeguard and the browser check is what the editor sees.

## Hooks

| Hook | When | Does |
|---|---|---|
| `ProcessPageEdit::execute` | before | Endpoints (`?mediafiles=video\|poster`) |
| `InputfieldImage::renderReadyHook` | after | Checks the core methods it needs (else a warning, and the field is left to core); wrap class `InputfieldHasMediaFiles`, `data-mf-exts`, `data-mf-max`, `data-mf-dims`, `data-mf-jpg-posters-only`; loads JS/CSS, labels and the theme's button classes; orphan cleanup |
| `InputfieldImage::renderItem` | after | Hidden `<span class="mfVideo" data-video data-url data-poster>` in poster tiles; removes video keys core copied on a replace upload |
| `InputfieldImage::renderList` | after | Edit panel hint "drop in new image file to replace" → "drop in new file to replace" (core's translated text is replaced) |
| `InputfieldFile::processInput` | before | Allows jpg posters; notes posters with videos |
| `InputfieldFile::processInput` | after | Queues videos of posters core removed |
| `InputfieldFile::processInputAddFile` | before | Refuses non-poster jpgs on videos-only fields |
| `InputfieldFile::fileAdded` | before | Removes video keys core copied from a replaced file |
| `InputfieldFile::processInputFile` | before | Rename |
| `InputfieldFile::processInputFile` | after | Poster that replaced an item keeps its own name |
| `InputfieldFile::processInputDeleteFile` | after | Delete notice |
| `Pagefiles::delete` | after | Queues the video |
| `Pages::saveReady` | before | In changed fields, stores links for 0.9.x posters and writes a missing `videoType` (skips new pages) |
| `Pages::saved`, `Pages::savedField` | after | Deletes queued videos |

Assets load in `renderReadyHook`, so repeater items loaded by AJAX work: core's `InputfieldRepeater::preloadInputfieldAssets()` renders every field in the repeater's field list on page load, in all loading modes. The JS listens at document level.

## Core contact points

Check these after a ProcessWire upgrade:

- Core reads `evt.dataTransfer.files` / `input.files` in the same tick as the drop/change event (the swap relies on running first, in the capture phase).
- Core inserts the tile for a dropped file at the drop position; new tiles carry their filename in `.InputfieldImageEdit__name`; core triggers `change` on the inputfield after each upload and `AjaxUploadDone` on the grid when all are done.
- The rename input `rename_<inputfieldname>_<md5(basename)>`, applied in `processInputFile`.
- `InputfieldFile.labels['bad-ext']` in the browser.
- Repeater items expose `data-editUrl`; repeater inputfield names end in `_repeater<id>`.
- Replace by drop on an open item: core's `uploadReplace` is set on `dragenter` of `.InputfieldImageEdit__imagewrapper img`; the upload sends `X-REPLACENAME`; `InputfieldImage::renderItem()` copies the replaced file's filedata; `processInputFile` handles `replace_<id>` with `Pagefiles::rename()` (queued).
- `processInputAddFile` copies the replaced file's filedata and calls `fileAdded()` (which renders the new tile) before returning; single-image fields remove the old file with `Pagefiles::remove()`.
- `InputfieldImage` `themeSettings` (`buttonClass`, `buttonText`) style the frame button like Crop/Focus.

### When core changes

The checks are conservative: the field should keep working whenever it can. Video uploads are only turned off when they certainly can't work; anything else is reported and left on. Images keep working through core either way, and the frontend is not affected, because it only reads `filedata()`.

- **Hooked or called methods missing** (`coreChanges()` lists them): on render, the field is left to core and a warning names the missing methods. No JS is loaded, and core refuses video uploads with "Invalid image".
- **The upload swap can't work** (no upload element with `data-fieldname`, no `DataTransfer` in the browser, the dropped or selected file list could not be replaced, or the swap code threw an error): video uploads are turned off for that field, with a message. Core then refuses the videos itself, and nothing is left behind. While off, each video an editor adds is refused with "Not uploaded: video uploads are off for this field."
- **No poster tile found** 30 seconds after core finished uploading: the editor is told the video wasn't uploaded and to remove its grey image if one was added. Nothing is turned off. If core showed an error meanwhile (it refused the poster and said why, e.g. image limits), no message is added.
- **Display markup not found** (tile image, edit panel image) or an error while showing videos or setting a frame: noted in the browser console only. The video then shows as its poster image.

Details always go to the browser console (`MediaFiles: …`). Videos already uploaded are not touched; the module's orphan cleanup removes videos it uploaded that never got linked to a poster.

Tested with ProcessWire 3.0.277 and the dev branch of 2026-12-03: admin themes Uikit, Default and Reno; repeaters and nested repeaters (all loading modes, including items loaded and added by AJAX); image fields with min/max dimensions (also reject + server-side resize), single-image fields (replacing image ↔ video), overwrite mode; the same video in several fields and repeater items of one page at once (also two different videos with the same name in one upload), with a different frame and rename on each; Repeater Matrix 0.1.5, with the field in the page and in a repeater inside a matrix block.

**Core issue, fixed on the dev branch** ([processwire/processwire-issues#2384](https://github.com/processwire/processwire-issues/issues/2384), fixed in [processwire/processwire@c4bc04ac](https://github.com/processwire/processwire/commit/c4bc04ac) on 2026-12-01, after 3.0.277): core builds image tile ids from the filename only (`file_` + md5 of the name), so the same filename in two image fields on one page (e.g. two repeater items) gives duplicate ids. In older versions, closing one item's edit panel moves its inputs into the other tile, and renaming one then renames both. This happens with plain images too. The fix keeps the ids and looks up tiles within their own field. The module's frame button does the same, so it works in older versions too.

## Video size limit

The limit is `min(post_max_size, field Max file size)`. It is checked in the browser (`data-mf-max`) and on the server (`Content-Length` and `WireUpload`). `upload_max_filesize` does not apply: the video is the raw request body, streamed to disk, so `memory_limit` doesn't matter either.

To accept larger videos, raise:

- PHP: `post_max_size` (php.ini, `.user.ini` or the hosting panel). Slow connections may also need `max_input_time`.
- nginx: `client_max_body_size`.
- Apache: `LimitRequestBody`, if set.

A module setting can't go above `post_max_size`, because PHP discards larger requests before ProcessWire runs. Use the field's **Max file size** to set a lower limit per field.

## Upgrading

**From 1.0.0:** 1.0.1 added `videoType`. `___upgrade()` writes it on the existing posters of every field that allows a video extension (a quiet save per page). Posters it misses get it the next time their field is saved.

### From 0.9.x

0.9.x wrote the same filedata keys, so existing videos keep working. Posters without filedata that are named exactly `<name>_video-poster.<jpg|jpeg|png|webp>`, next to `<name>.<videoext>`, are linked by name when shown, and the link is stored the next time that field is saved.

## Uninstalling

`___uninstall()` warns about fields that still allow video extensions and deletes the WireCache record. It changes no fields and deletes no files. Without the module, posters are normal images, `filedata('video')` stays, and core rejects new video uploads as "Invalid image".
