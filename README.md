# MediaFiles

Videos in ProcessWire image fields, next to images and in any order. No new field type: each video is stored as a poster image, with the video file next to it. The poster is created from the video's first frame, and editors can choose another frame later.

The module adds only what videos need: a player in the edit panel and a way to choose the poster frame. Everything else is core's image field, working as it always does. Uninstalling breaks nothing: your website keeps showing the videos, and the admin is a plain image field again.

## Quick start

1. **Install:** copy the `MediaFiles` folder to `site/modules/`, go to **Modules → Refresh** and install **Media Files** (ProcessWire 3.0.154 or newer).
2. **Enable videos:** add `mp4` to an image field's **Valid file extensions** (Details tab).
3. **Show them:** in your template, a poster with a video has `filedata('video')`:

```php
<?php foreach($page->gallery as $img):
	if($video = $img->filedata('video')): ?>
		<video controls playsinline poster="<?= $img->url ?>" src="<?= $img->pagefiles->url . rawurlencode($video) ?>"></video>
	<?php else: ?>
		<img src="<?= $img->url ?>" alt="<?= $sanitizer->entities($img->description) ?>">
	<?php endif;
endforeach; ?>
```

That's it. Editors add videos like images, and pick another poster frame with **Set current frame as poster**.

---

**Everything below is reference.** Read it when you need it:

- [Video formats](#video-formats): which files play in every browser
- [Field settings](#field-settings): webm and ogv, videos-only fields, image limits, video size
- [Template examples](#template-examples) and [filedata keys](#filedata-keys)
- [Troubleshooting](#troubleshooting)
- [Upgrading from 0.9.x](#upgrading-from-09x) and [uninstall](#uninstall)
- For developers (adding videos from code, hooks, server limits): [API.md](API.md)

## Video formats

Videos are stored as uploaded, not converted or compressed, so the file has to play in your visitors' browsers.

- **Use mp4 with H.264 video (and AAC audio).** It plays in every current browser.
- **HEVC (H.265) plays only in some browsers**, mainly Safari. iPhones record HEVC by default ("High Efficiency"). In Chrome and Firefox, these videos may not play on the website, and the admin can't take a poster frame from them (the poster stays grey). Export them as H.264, or set the iPhone to **Settings → Camera → Formats → Most Compatible**.
- **`.mov` files are not accepted.** Export or convert them to mp4.
- Compress videos for the web before uploading (e.g. with HandBrake). Phone and camera files are often much larger than needed.

## Field settings

- **Extensions:** `mp4`, `webm` and `ogv` are supported.
- **Videos-only fields:** posters uploaded in the admin are always jpg. If the field doesn't list jpg (e.g. just `mp4`), the module accepts jpg there for posters only.
- **Image limits** (min/max dimensions, megapixels) apply to posters too. Frames are scaled to fit.
- **Video size:** the largest video accepted is PHP's `post_max_size`, or the field's **Max file size** if that is lower. To accept larger videos, raise the server limits (see [API.md](API.md#video-size-limit)).

## Template examples

The template code uses core's `filedata()`, so it keeps working even if the module is uninstalled. Posters are normal `Pageimage`s: resize, crop and focus work as for any image. The video is served as uploaded.

### Multiple images field

```php
<?php foreach($page->gallery as $img):
	$video = $img->filedata('video');
	$alt = $sanitizer->entities($img->description);
	if($video):
		$url = $img->pagefiles->url . rawurlencode($video);
		$type = str_replace('ogv', 'ogg', $img->filedata('videoExt')); ?>
		<video controls playsinline preload="none"
			poster="<?= $img->width(1600)->url ?>"
			width="<?= $img->width ?>" height="<?= $img->height ?>"
			aria-label="<?= $alt ?>">
			<source src="<?= $url ?>" type="video/<?= $type ?>">
		</video>
	<?php else: ?>
		<img src="<?= $img->width(1600)->url ?>" alt="<?= $alt ?>"
			width="<?= $img->width ?>" height="<?= $img->height ?>" loading="lazy">
	<?php endif;
endforeach; ?>
```

### Single image field

A field with **Maximum files allowed = 1** returns one `Pageimage` (or `null` when empty):

```php
<?php $img = $page->hero;
if($img):
	$video = $img->filedata('video');
	if($video):
		$type = str_replace('ogv', 'ogg', $img->filedata('videoExt')); ?>
		<video autoplay muted loop playsinline poster="<?= $img->url ?>">
			<source src="<?= $img->pagefiles->url . rawurlencode($video) ?>" type="video/<?= $type ?>">
		</video>
	<?php else: ?>
		<img src="<?= $img->url ?>" alt="<?= $sanitizer->entities($img->description) ?>">
	<?php endif;
endif; ?>
```

### Filedata keys

All keys are set on the poster image. On normal images they are empty (`null`).

| Key | Example | Notes |
|---|---|---|
| `filedata('video')` | `"example.mp4"` | Video filename. Use this to tell videos from images. Same as `videoFilename`. |
| `filedata('videoFilename')` | `"example.mp4"` | Video filename with extension. |
| `filedata('videoBasename')` | `"example"` | Video filename without extension. |
| `filedata('videoExt')` | `"mp4"` | Lowercase extension: `mp4`, `webm` or `ogv`. For the `type` attribute, `ogv` is `video/ogg`. |
| `filedata('videoFilesize')` | `1234567` | Size in bytes, when the video was uploaded or renamed. |
| `filedata('videoFilesizeStr')` | `"1.2 MB"` | Same size, formatted for display (e.g. next to a download link). |

Video URL: `$img->pagefiles->url . rawurlencode($img->filedata('video'))`
Video path on disk: `$img->pagefiles->path . $img->filedata('video')`

## Troubleshooting

**The poster stays grey after uploading.** The browser couldn't read the video, usually an HEVC (H.265) video in Chrome or Firefox. The video is saved anyway. Open the page in Safari and use **Set current frame as poster**, or re-export the video as H.264 (see [Video formats](#video-formats)).

**The video plays in the admin but not on the website.** Check the format first: HEVC plays mainly in Safari. Then check your template: the URL must be built from `filedata('video')`, and the `type` attribute must match the file (`ogv` is `video/ogg`).

**"The video is larger than the server allows (…)"** The limit is PHP's `post_max_size`, or the field's **Max file size** if that is lower. Raise the server limits (see [API.md](API.md#video-size-limit)) or compress the video.

**"Invalid image" when uploading a video.** The module isn't handling this field. Check that the module is installed and that the field's **Valid file extensions** include the video's extension (`mp4`, `webm` or `ogv`). Also look for a "video uploads are off" message on the page (see below).

**"Poster image not found, please save the page and try again."** The page changed in another tab or session, or its unsaved uploads were cleared. Save the page and upload the video again.

**"Invalid request (CSRF), please reload the page."** The session expired. Reload the page and upload again.

**"… this field accepts jpg only as video poster."** The field allows videos but not jpg images. The module accepts jpg there only for video posters. Add `jpg` to the field's valid extensions if editors should upload jpg images too.

**"The video was not uploaded. If a grey image was added for it, remove it before saving."** The video's poster didn't appear after the upload. Remove the grey image, if there is one, and try again. If it keeps happening, open the browser console: details start with `MediaFiles:`.

**"Video uploads are off for this field …" or "Video uploads and editing are off …"** Something the module relies on in ProcessWire's image field works differently, usually after a ProcessWire update. Images work as usual, and videos already on the website are not affected. Update the module, or report the message and your ProcessWire version.

**Video files left on disk.** Deleting a video item and saving the page deletes its video file. Videos uploaded but never linked to a saved poster (e.g. when the page wasn't saved) are removed automatically, 10 minutes or more after the upload, the next time the page is edited.

## Upgrading from 0.9.x

Replace the `MediaFiles` folder and go to **Modules → Refresh**. Existing videos keep working, and your template code doesn't need to change: 1.0 writes the same filedata keys (details in [API.md](API.md#upgrading-from-09x)).

## Uninstall

Nothing on the website breaks: posters stay normal images, and video files stay on disk. Uninstalling lists the fields that still allow video extensions. Remove those extensions if editors should no longer upload videos (without the module, core rejects them as "Invalid image").

## License

MIT
