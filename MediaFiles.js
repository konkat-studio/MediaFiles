/**
 * MediaFiles admin: videos in image fields.
 *
 * Upload: before core reads the dropped/selected files, each video is swapped for a placeholder poster
 * image at the same position in the list. Core then uploads everything natively (drop position, order,
 * progress, errors). When core has added the poster tile, the module replaces the placeholder with a real
 * frame and uploads the video to the server, which links it to that poster.
 */
(function($) {
	'use strict';

	if(window.MediaFilesLoaded) return;
	window.MediaFilesLoaded = true;

	var cfg = (window.ProcessWire && ProcessWire.config && ProcessWire.config.MediaFiles) || {};
	var labels = cfg.labels || {};
	var MARK = '_video-poster';
	var FRAME_TIMEOUT = 8000;
	var uploading = 0;

	/* ---------------------------------------------------------------------
	 * Field helpers
	 * ------------------------------------------------------------------ */

	function fieldOf(el) {
		return $(el).closest('.InputfieldHasMediaFiles');
	}

	function videoExts($f) {
		return ($f.attr('data-mf-exts') || '').split(' ').filter(Boolean);
	}

	function extOf(name) {
		var i = name.lastIndexOf('.');
		return i < 0 ? '' : name.slice(i + 1).toLowerCase();
	}

	function isVideo($f, file) {
		return videoExts($f).indexOf(extOf(file.name)) > -1;
	}

	/** Posters are always jpg (the server lets jpg posters in even if the field doesn't list jpg) */
	var POSTER = { ext: 'jpg', mime: 'image/jpeg' };

	/** Filename base that core's upload sanitizer leaves unchanged (so the poster tile can be found again) */
	function safeBase(name) {
		var b = name.replace(/\.[^.]*$/, '');
		if(b.normalize) b = b.normalize('NFD').replace(/[̀-ͯ]/g, '');
		b = b.replace(/ß/g, 'ss').toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^[_-]+|[_-]+$/g, '');
		return (b || 'video').slice(0, 60);
	}

	/** URL that core uploads to for this field (repeater items post to their own page) */
	function postUrl($f, action) {
		var $item = $f.closest('.InputfieldRepeaterItem');
		var url = $item.length ? $item.attr('data-editUrl') : $f.find('.InputfieldImageUpload').first().data('posturl');
		if(!url) url = $f.closest('form').attr('action') || window.location.href;
		return url + (url.indexOf('?') > -1 ? '&' : '?') + 'mediafiles=' + action;
	}

	function fieldName($f) {
		return String($f.find('.InputfieldImageUpload').first().data('fieldname') || '');
	}

	function csrf($f) {
		var $t = $f.closest('form').find('input._post_token').first();
		if(!$t.length) $t = $('input._post_token').first();
		return { name: $t.attr('name'), value: $t.val() };
	}

	function showError($f, filename, message) {
		var $errors = $f.find('.InputfieldImageErrors').first();
		var text = $('<span />').text(message).html();
		if(filename) text = '<b>' + $('<span />').text(filename).html() + ':</b> ' + text;
		$errors.append('<li><i class="fa fa-fw fa-warning"></i> ' + text + '</li>');
	}

	/** Core's "invalid extension" message, listing the field's own extensions (without the poster jpg) */
	function badExtMessage($f) {
		var exts = String($f.find('.InputfieldImageUpload').first().data('extensions') || '').split(/[\s,]+/)
			.filter(function(e) { return e && e !== 'jpg'; }).join(' ');
		var fileLabels = (window.ProcessWire && ProcessWire.config.InputfieldFile && ProcessWire.config.InputfieldFile.labels) || {};
		return fileLabels['bad-ext'] ? fileLabels['bad-ext'].replace('EXTENSIONS', exts) : 'Invalid file extension, please use one of: ' + exts;
	}

	function fmtBytes(n) {
		if(n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
		if(n >= 1048576) return Math.round(n / 1048576) + ' MB';
		return Math.max(1, Math.round(n / 1024)) + ' kB';
	}

	/**
	 * Video uploads certainly can't work in this field (what the swap needs is missing, it didn't take, or it threw):
	 * turn them off and say so once. Images keep working through core, and nothing changes for videos already saved.
	 * Only for certain cases: anything that may still work is left on (see warn()).
	 */
	function broken($f, detail) {
		if(window.console) console.warn('MediaFiles:', detail);
		if(!$f || !$f.length || $f.data('mfBroken')) return;
		$f.data('mfBroken', true);
		showError($f, '', labels.broken || 'Video uploads are off for this field.');
	}

	/** Something only affects how videos are shown (player, frame button): note it in the console, change nothing */
	function warn(detail) {
		if(window.console) console.warn('MediaFiles:', detail);
	}

	/** Run fn; on an error, don't break the page's other scripts. Upload code turns videos off, display code only warns. */
	function guard($f, fn, displayOnly) {
		try {
			return fn();
		} catch(err) {
			if(displayOnly) warn(err);
			else broken($f, err);
		}
	}

	/** What the upload swap needs from core and the browser */
	function canSwap($f) {
		if(!fieldName($f)) return 'upload element (.InputfieldImageUpload data-fieldname) not found';
		try { new DataTransfer(); } catch(e) { return 'DataTransfer not supported'; }
		return '';
	}

	function sameFiles(a, b) {
		if(!a || !b || a.length !== b.length) return false;
		for(var i = 0; i < a.length; i++) if(a[i].name !== b[i].name || a[i].size !== b[i].size) return false;
		return true;
	}

	/* ---------------------------------------------------------------------
	 * Tiles
	 * ------------------------------------------------------------------ */

	/** Poster basename of a tile (from the server marker, a claimed upload, or core's name element) */
	function posterName($t) {
		return $t.children('.mfVideo').attr('data-poster') || $t.data('mfPoster') ||
			$.trim($t.find('.InputfieldImageEdit__name').first().text());
	}

	/** Format for a new frame: the server only accepts the poster's own image type (png posters can come from addVideo() or 0.9.x) */
	function posterType(name) {
		var ext = String(name).split('.').pop().toLowerCase();
		if(ext === 'png') return { ext: 'png', mime: 'image/png' };
		if(ext === 'webp') return { ext: 'webp', mime: 'image/webp' };
		return POSTER;
	}

	/** Current video name without extension (what core's rename input holds for a video item) */
	function videoBase($t) {
		return String($t.children('.mfVideo').attr('data-video') || '').replace(/\.[^.]+$/, '');
	}

	/** Core's item id ("<field>_<hash>"), from the delete checkbox that always stays in the tile */
	function itemId($t) {
		var name = $t.find('.gridImage__deletebox').attr('name') || '';
		return name.indexOf('delete_') === 0 ? name.slice(7) : '';
	}

	function setBusy($t, busy) {
		var $inner = $t.find('.gridImage__hover .gridImage__inner').first();
		if(busy) {
			$t.addClass('gridImageUploading mfBusy');
			if(!$inner.children('.gridImage__progress').length) {
				$inner.append('<progress class="gridImage__progress" min="0" max="100" value="0"></progress>' +
					'<div class="gridImage__resize"><i class="fa fa-spinner fa-spin fa-2x fa-fw"></i></div>');
			}
			$inner.children('.gridImage__resize').show();
		} else {
			$t.removeClass('gridImageUploading mfBusy');
			$inner.children('.gridImage__progress, .gridImage__resize').remove();
		}
	}

	function bust(url) {
		return String(url || '').split('?')[0] + '?mf=' + Date.now();
	}

	/** Show the new poster everywhere the tile's image appears */
	function refreshPoster($t, url) {
		var src = bust(url);
		// the grid shows an admin thumbnail variation, which the server just removed: show the original until reload
		$t.find('.gridImage__overflow img').attr({ src: src, 'data-original': src }).removeAttr('srcset');
		$t.find('.gridImage__overflow > .mfVideoPlayerWrap video').attr('poster', src);
		var $edit = $t.closest('.gridImages').find('.InputfieldImageEdit--active[data-for="' + $t.attr('id') + '"]');
		$edit.find('img.InputfieldImageEdit__image').attr({ src: src, 'data-original': src });
		$edit.find('.mfPanelPlayer video').attr('poster', src);
	}

	/** Add the video UI to a tile that has a linked video (idempotent). Markup and classes as in 0.9.x. */
	function decorate($t) {
		var $meta = $t.children('.mfVideo');
		if(!$meta.length || $t.hasClass('mfVideoItem')) return;
		var video = $meta.attr('data-video');
		var $overflow = $t.find('.gridImage__overflow').first();
		if(!$overflow.length) return warn('tile image (.gridImage__overflow) not found');
		var poster = $overflow.find('img').attr('data-original') || '';
		$t.addClass('mfVideoItem');
		$overflow
			.append('<span class="mfPlayIcon uk-position-absolute uk-position-bottom-right"><i class="fa fa-video-camera"></i></span>')
			.append($('<div class="video-info-element mfVideoPlayerWrap" hidden><video class="mfVideoPlayer uk-width-1-1" controls preload="none"></video></div>')
				.find('video').attr({ src: $meta.attr('data-url'), poster: poster }).end());
		// item data is in the tile, or in the edit panel while that is open for this tile
		var $data = $t.find('.ImageData').first();
		if(!$data.children().not('.InputfieldFileSort').length) {
			$data = $t.closest('.gridImages').find('.InputfieldImageEdit__edit[data-current="' + $t.attr('id') + '"]');
		}
		showVideoName($data.find('.InputfieldImageEdit__name').first(), video);
		var $btns = $data.find('.InputfieldImageEdit__buttons').first();
		if($btns.length && !$btns.next('.mfVideoBtnsWrap').length) $btns.after(frameButton());
	}

	/** Show the video's name in core's filename heading (icon, video basename, video extension) */
	function showVideoName($h2, video) {
		var $span = $h2.children('span').first();
		if(!$span.length || $h2.hasClass('mfVideoName')) return;
		var dot = video.lastIndexOf('.');
		$h2.addClass('mfVideoName');
		// stays editable like core: the rename input then holds the video's name (renamed on save, see hookRename)
		$span.text(dot < 0 ? video : video.slice(0, dot));
		var next = $span[0].nextSibling;
		while(next && next.nodeType === 3) {
			var remove = next;
			next = next.nextSibling;
			remove.parentNode.removeChild(remove);
		}
		if(dot > -1) $span[0].parentNode.insertBefore(document.createTextNode(video.slice(dot)), $span[0].nextSibling);
		$span.before('<i class="fa fa-video-camera mfVideoNameIcon"></i> ');
	}

	/** Styled like core's Crop/Focus buttons in the current admin theme (Uikit: small text link) */
	function frameButton() {
		var cls = cfg.buttonClass || 'uk-button uk-button-small uk-button-text uk-margin-small-right';
		var label = $('<span>').text(labels.setFrame || 'Set current frame as poster').html();
		var inner = (cfg.buttonText || '{out}').replace('{out}', '<i class="fa fa-camera"></i> ' + label);
		return $('<div class="video-info-element mfVideoBtnsWrap uk-margin-bottom"><button type="button" class="mfSetPosterBtn ' + cls + '">' + inner + '</button></div>');
	}

	function decorateAll($scope) {
		// the scope may be the field wrapper itself, so check each tile's field instead of a descendant selector
		$scope.find('.gridImage').addBack('.gridImage').each(function() {
			if(fieldOf(this).length) decorate($(this));
		});
	}

	/* ---------------------------------------------------------------------
	 * Frames
	 * ------------------------------------------------------------------ */

	/**
	 * Poster size within the field's image limits (data-mf-dims: min width, min height, max width, max height,
	 * max megapixels), so core accepts the placeholder and frames don't bypass the limits. Min wins over max.
	 */
	function fitSize($f, w, h) {
		var d = ($f.attr('data-mf-dims') || '').split(' ').map(Number);
		w = w || 1920;
		h = h || 1080;
		var s = 1;
		if(d[2]) s = Math.min(s, d[2] / w);
		if(d[3]) s = Math.min(s, d[3] / h);
		if(d[4]) s = Math.min(s, Math.sqrt(d[4] * 1000000 / (w * h)));
		if(d[0]) s = Math.max(s, d[0] / w);
		if(d[1]) s = Math.max(s, d[1] / h);
		return { w: Math.max(Math.round(w * s), d[0] || 0), h: Math.max(Math.round(h * s), d[1] || 0) };
	}

	function canvasBlob(source, size, type) {
		return new Promise(function(resolve) {
			var c = document.createElement('canvas');
			c.width = size.w;
			c.height = size.h;
			var ctx = c.getContext('2d');
			if(source) {
				ctx.drawImage(source, 0, 0, c.width, c.height);
			} else {
				ctx.fillStyle = '#8a8a8a';
				ctx.fillRect(0, 0, c.width, c.height);
			}
			c.toBlob(function(b) { resolve(b && b.size > 100 ? b : null); }, type.mime);
		});
	}

	/** Grey placeholder image, built synchronously so it can join core's upload list */
	function placeholderFile($f, name, type) {
		var size = fitSize($f, 1920, 1080);
		var c = document.createElement('canvas');
		c.width = size.w;
		c.height = size.h;
		var ctx = c.getContext('2d');
		ctx.fillStyle = '#8a8a8a';
		ctx.fillRect(0, 0, c.width, c.height);
		var data = c.toDataURL(type.mime, 0.6);
		var bin = atob(data.split(',')[1]);
		var bytes = new Uint8Array(bin.length);
		for(var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
		return new File([bytes], name, { type: type.mime });
	}

	/** First frame (at 0.5s) of a video file; resolves null if the browser cannot decode it in time */
	function extractFrame($f, file, type) {
		return new Promise(function(resolve) {
			var v = document.createElement('video');
			var url = URL.createObjectURL(file);
			var done = false;
			function finish(blob) {
				if(done) return;
				done = true;
				clearTimeout(timer);
				URL.revokeObjectURL(url);
				resolve(blob);
			}
			var timer = setTimeout(function() { finish(null); }, FRAME_TIMEOUT);
			v.muted = true;
			v.playsInline = true;
			v.preload = 'auto';
			v.onloadeddata = function() { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); };
			v.onseeked = function() { canvasBlob(v, fitSize($f, v.videoWidth, v.videoHeight), type).then(finish); };
			v.onerror = function() { finish(null); };
			v.src = url;
		});
	}

	/** Current frame of a player element (loads it first if needed) */
	function captureFrame($f, video, type) {
		return new Promise(function(resolve) {
			function grab() {
				canvasBlob(video, fitSize($f, video.videoWidth, video.videoHeight), type).then(resolve);
			}
			if(video.readyState >= 2) return grab();
			video.preload = 'auto';
			$(video).one('loadeddata', grab);
			video.load();
		});
	}

	/* ---------------------------------------------------------------------
	 * Server requests
	 * ------------------------------------------------------------------ */

	function request(xhr, body) {
		return new Promise(function(resolve, reject) {
			xhr.onload = function() {
				var data = null;
				try { data = JSON.parse(xhr.responseText); } catch(e) {}
				if(data && !data.error && xhr.status < 400) return resolve(data);
				reject(new Error(data && data.error ? data.error : (labels.serverError || 'The server could not process the request (%s).').replace('%s', 'HTTP ' + xhr.status)));
			};
			xhr.onerror = function() { reject(new Error(labels.networkError || 'The connection to the server failed.')); };
			xhr.send(body);
		});
	}

	function sendFrame($f, poster, blob) {
		var token = csrf($f);
		var fd = new FormData();
		fd.append('mf_field', fieldName($f));
		fd.append('mf_poster', poster);
		fd.append('file', blob, poster);
		if(token.name) fd.append(token.name, token.value);
		var xhr = new XMLHttpRequest();
		xhr.open('POST', postUrl($f, 'poster'), true);
		xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
		return request(xhr, fd);
	}

	function sendVideo($f, $t, poster, file) {
		var token = csrf($f);
		var xhr = new XMLHttpRequest();
		xhr.open('POST', postUrl($f, 'video'), true);
		xhr.setRequestHeader('X-FILENAME', encodeURIComponent(file.name));
		xhr.setRequestHeader('X-MF-FIELD', fieldName($f));
		xhr.setRequestHeader('X-MF-POSTER', encodeURIComponent(poster));
		xhr.setRequestHeader('Content-Type', 'application/octet-stream');
		xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
		if(token.name) xhr.setRequestHeader('X-' + token.name, token.value);
		xhr.upload.addEventListener('progress', function(e) {
			if(e.lengthComputable) $t.find('.gridImage__progress').val(Math.round(e.loaded / e.total * 100));
		});
		return request(xhr, file);
	}

	/* ---------------------------------------------------------------------
	 * Upload: swap videos for placeholders, then finish each one when core has added its tile
	 * ------------------------------------------------------------------ */

	/**
	 * Returns { files: FileList with each video replaced by a placeholder poster, jobs: the videos to finish },
	 * or null if there are no videos. Jobs are added to the field by commitJobs() once core got the new list.
	 */
	function swapFiles($f, files) {
		var jpgPostersOnly = $f.attr('data-mf-jpg-posters-only') === '1';
		var touch = false;
		for(var i = 0; i < files.length; i++) {
			if(isVideo($f, files[i]) || (jpgPostersOnly && extOf(files[i].name) === 'jpg')) touch = true;
		}
		if(!touch) return null;
		if(!$f.data('mfBroken')) {
			var problem = canSwap($f);
			if(problem) broken($f, problem);
		}

		var type = POSTER;
		var max = parseInt($f.attr('data-mf-max'), 10) || 0;
		var off = $f.data('mfBroken');
		var out = new DataTransfer();
		var jobs = [];

		// tiles that exist now are not candidates for the new posters
		$f.find('.gridImage').each(function() { $(this).data('mfSeen', true); });

		for(var n = 0; n < files.length; n++) {
			var file = files[n];
			if(jpgPostersOnly && extOf(file.name) === 'jpg') {
				// the field accepts jpg only for video posters: refuse it with core's own message
				showError($f, file.name, badExtMessage($f));
				continue;
			}
			if(!isVideo($f, file)) {
				out.items.add(file);
				continue;
			}
			if(off) {
				showError($f, file.name, labels.off || 'Not uploaded: video uploads are off for this field.');
				continue;
			}
			if(max && file.size > max) {
				showError($f, file.name, (labels.tooLarge || 'The video is larger than the server allows (%s).').replace('%s', fmtBytes(max)));
				continue;
			}
			var poster = safeBase(file.name) + MARK + '.' + type.ext;
			out.items.add(placeholderFile($f, poster, type));
			jobs.push({ file: file, poster: poster, type: type, frame: extractFrame($f, file, type) });
		}
		return { files: out.files, jobs: jobs };
	}

	/** Core got the swapped list: wait for the new poster tiles */
	function commitJobs($f, jobs) {
		if(!jobs.length) return;
		var now = Date.now();
		var errorCount = $f.find('.InputfieldImageErrors li').length;
		jobs.forEach(function(j) { j.seen = now; j.errors = errorCount; });
		$f.data('mfJobs', ($f.data('mfJobs') || []).concat(jobs));
		watch($f);
	}

	/**
	 * Until every pending video has found its poster tile: look for new tiles, and tell the editor about a video
	 * whose poster never showed up although core has finished uploading. Stays silent if core showed an error
	 * meanwhile (it refused the poster and said why), and turns nothing off: the next upload may work.
	 */
	function watch($f) {
		if($f.data('mfWatch')) return;
		var timer = setInterval(function() {
			guard($f, function() {
				claimTiles($f);
				var jobs = $f.data('mfJobs') || [];
				var now = Date.now();
				var busy = $f.find('.gridImageUploading').not('.mfBusy').length > 0;
				var errorCount = $f.find('.InputfieldImageErrors li').length;
				$f.data('mfJobs', jobs.filter(function(j) {
					if(busy) j.seen = now;
					if(now - j.seen < 30000) return true;
					if(errorCount > j.errors) return false;   // core said why (e.g. image limits): nothing to add
					showError($f, j.file.name, labels.unlinked || 'The video was not uploaded. If a grey image was added for it, remove it before saving.');
					warn('no poster tile found for ' + j.poster);
					return false;
				}));
			});
			if(!($f.data('mfJobs') || []).length) {
				clearInterval(timer);
				$f.removeData('mfWatch');
			}
		}, 2000);
		$f.data('mfWatch', timer);
	}

	/** Match new tiles from core to pending video jobs */
	function claimTiles($f) {
		var jobs = $f.data('mfJobs');
		if(!jobs || !jobs.length) return;
		$f.find('.gridImage').not('.gridImageUploading, .gridImagePlaceholder').each(function() {
			var $t = $(this);
			if($t.data('mfSeen') || $t.data('mfPoster')) return;
			$t.data('mfSeen', true);
			var name = $.trim($t.find('.InputfieldImageEdit__name').first().text());
			// after a replace, core shows the replaced item's name: the poster's own name is in its URL
			var file = String($t.find('.gridImage__overflow img').first().attr('data-original') || '').split('?')[0].split('/').pop();
			for(var i = 0; i < jobs.length; i++) {
				var base = jobs[i].poster.replace(/\.[^.]+$/, '');   // only [a-z0-9_-], safe in a RegExp
				var re = new RegExp('^' + base + '(-\\d+)?\\.' + jobs[i].type.ext + '$');
				if(re.test(file)) name = file;
				if(re.test(name)) {
					var job = jobs.splice(i, 1)[0];
					$t.data('mfPoster', name);
					finishUpload($f, $t, job);
					break;
				}
			}
		});
	}

	function finishUpload($f, $t, job) {
		uploading++;
		setBusy($t, true);
		job.frame
			.then(function(blob) {
				if(!blob) return null;
				return sendFrame($f, $t.data('mfPoster'), blob)
					.then(function(r) { refreshPoster($t, r.url); })
					.catch(function() { /* keep the grey poster */ });
			})
			.then(function() {
				return sendVideo($f, $t, $t.data('mfPoster'), job.file);
			})
			.then(function(r) {
				$t.children('.mfVideo').remove();
				$t.append($('<span class="mfVideo" hidden></span>').attr({ 'data-video': r.video, 'data-url': r.url, 'data-poster': $t.data('mfPoster') }));
				setBusy($t, false);
				decorate($t);
				// a replaced item: core re-opened it before its video was linked
				if($t.closest('.gridImages').find('.InputfieldImageEdit--active[data-for="' + $t.attr('id') + '"]').length) setupPanel($t);
			})
			.catch(function(err) {
				setBusy($t, false);
				showError($f, job.file.name, (labels.failed || 'The video could not be uploaded:') + ' ' + err.message);
				// don't leave a poster without its video
				$t.find('.gridImage__deletebox').prop('checked', true).trigger('change');
			})
			.then(function() {
				uploading--;
			});
	}

	/* ---------------------------------------------------------------------
	 * Set current frame as poster
	 * ------------------------------------------------------------------ */

	function setFrame($btn) {
		var $edit = $btn.closest('.InputfieldImageEdit');
		// tile ids are "file_" + md5(filename), so the same filename in another field on the page has the same id:
		// look for the tile in the panel's own field only
		var $t = $edit.length ? $edit.closest('.gridImages').children('.gridImage').filter('[id="' + $edit.attr('data-for') + '"]') : $btn.closest('.gridImage');
		var $f = fieldOf($t);
		var video = ($edit.length ? $edit.find('.mfPanelPlayer video') : $t.find('.gridImage__overflow > .mfVideoPlayerWrap video')).get(0);
		var name = posterName($t);
		if(!video || !name) return;
		$btn.prop('disabled', true);
		captureFrame($f, video, posterType(name))
			.then(function(blob) {
				if(!blob) throw new Error(labels.noFrame || 'No frame could be taken from the video in this browser.');
				return sendFrame($f, name, blob);
			})
			.then(function(r) {
				refreshPoster($t, r.url);
				// on save the poster gets a fresh filename (see hookRename), so browsers don't show the cached frame
				var $rename = $('input[name="rename_' + itemId($t) + '"]');
				if(!$rename.val()) $rename.val(videoBase($t));
				if(!video.paused) video.pause();
			})
			.catch(function(err) {
				showError($f, name, err.message);
			})
			.then(function() {
				$btn.prop('disabled', false);
			});
	}

	/** Edit panel (grid view): show the video player instead of the image */
	function setupPanel($t) {
		var $edit = $t.closest('.gridImages').find('.InputfieldImageEdit--active');
		$edit.find('.mfPanelPlayer').remove();
		$edit.removeClass('mfVideoPanel');
		if(!$t.hasClass('mfVideoItem')) return;
		var $meta = $t.children('.mfVideo');
		var $img = $edit.find('img.InputfieldImageEdit__image');
		if(!$img.length) return warn('edit panel image (img.InputfieldImageEdit__image) not found');
		var $panel = $('<div class="video-info-element mfVideoPlayerWrap mfPanelPlayer"><video class="mfVideoPlayer uk-width-1-1" controls preload="metadata"></video></div>');
		$panel.find('video').attr({ src: $meta.attr('data-url'), poster: $img.attr('src') });
		$img.after($panel);
		$edit.addClass('mfVideoPanel');
	}

	/* ---------------------------------------------------------------------
	 * Events (document level: works for every field, including AJAX-loaded repeater items)
	 * ------------------------------------------------------------------ */

	// capture phase: runs before core reads the files
	document.addEventListener('drop', function(e) {
		var $f = fieldOf(e.target);
		if(!$f.length || !e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
		// dropped onto the open item's image or video: let core replace that item (it reads the target on dragenter,
		// which the video player covering the image doesn't pass on)
		var $wrap = $(e.target).closest('.InputfieldImageEdit__imagewrapper');
		if($wrap.length && !$wrap.closest('.InputfieldImageMax1').length) $wrap.find('img.InputfieldImageEdit__image').first().trigger('dragenter');
		guard($f, function() {
			var swap = swapFiles($f, e.dataTransfer.files);
			if(!swap) return;
			Object.defineProperty(e.dataTransfer, 'files', { value: swap.files, configurable: true });
			// core reads the list after this: if the swap didn't take, core uploads the videos itself (and refuses them)
			if(!sameFiles(e.dataTransfer.files, swap.files)) return broken($f, 'dropped file list could not be replaced');
			commitJobs($f, swap.jobs);
		});
	}, true);

	document.addEventListener('change', function(e) {
		var input = e.target;
		if(!input || input.type !== 'file' || !input.files || !input.files.length) return;
		var $f = fieldOf(input);
		if(!$f.length) return;
		guard($f, function() {
			var swap = swapFiles($f, input.files);
			if(!swap) return;
			input.files = swap.files;
			if(!sameFiles(input.files, swap.files)) return broken($f, 'selected file list could not be replaced');
			commitJobs($f, swap.jobs);
		});
	}, true);

	$(document)
		// core triggers "change" on the inputfield after each upload, and AjaxUploadDone when all are done
		.on('change', '.InputfieldHasMediaFiles', function() { var $f = $(this); guard($f, function() { claimTiles($f); }); })
		.on('AjaxUploadDone', '.InputfieldHasMediaFiles .gridImages', function() { var $f = fieldOf(this); guard($f, function() { claimTiles($f); }); })
		.on('reloaded', '.InputfieldHasMediaFiles', function() { var $f = $(this); guard($f, function() { decorateAll($f); }, true); })
		.on('click', '.InputfieldHasMediaFiles .gridImage__edit', function() {
			var $t = $(this).closest('.gridImage');
			guard(fieldOf($t), function() { decorate($t); }, true);
			setTimeout(function() { guard(fieldOf($t), function() { setupPanel($t); }, true); }, 0);   // after core has opened the panel
		})
		// core outlines the open image while a file is dragged over it: do the same for the video player covering it
		.on('dragenter dragleave', '.InputfieldHasMediaFiles .mfPanelPlayer', function(e) {
			var inside = e.type === 'dragenter' || $.contains(this, e.relatedTarget || document.body);
			$(this).closest('.InputfieldImageEdit__imagewrapper').toggleClass('InputfieldImageEdit__replace', inside);
		})
		.on('click', '.InputfieldHasMediaFiles .InputfieldImageEdit__close', function() {
			var $edit = $(this).closest('.InputfieldImageEdit');
			$edit.removeClass('mfVideoPanel').find('.mfPanelPlayer').remove();
		})
		.on('click', '.mfSetPosterBtn', function(e) {
			e.preventDefault();
			e.stopPropagation();
			var $btn = $(this);
			guard(fieldOf($btn), function() { setFrame($btn); }, true);
		});

	window.addEventListener('beforeunload', function(e) {
		if(!uploading) return;
		e.preventDefault();
		e.returnValue = labels.leave || '';
		return e.returnValue;
	});

	$(function() {
		$('.InputfieldHasMediaFiles').each(function() {
			var $f = $(this);
			guard($f, function() { decorateAll($f); }, true);
		});
	});

})(jQuery);
