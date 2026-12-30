(function () {
  'use strict';

  var MAX_PHOTOS = 5;
  var MAX_PHOTO_BYTES = 10 * 1024 * 1024;
  var COMPRESS_FROM_BYTES = 2.5 * 1024 * 1024;
  var MAX_PHOTO_SIDE = 2560;
  // /v2 принимает заявки только с актуальной версией отдельного согласия.
  // Два адреса одного и того же Worker: если один не отвечает, форма сама
  // переходит на второй. На разных сетях проблемными бывают разные адреса
  // Cloudflare, поэтому запасной вход заметно повышает надёжность.
  var ZAYAVKA_WEBHOOKS = [
    'https://forma.landinglab.pro/v2',
    'https://artel-zayavka-test-28-12.zhivye-cvety.workers.dev/v2'
  ];
  var ZAYAVKA_PROBE_TIMEOUT_MS = 5000;
  var ZAYAVKA_PHOTO_TIMEOUT_MS = 15000;
  var ZAYAVKA_SUBMIT_TIMEOUT_MS = 20000;
  // Выбранный при открытии страницы рабочий адрес. Его проверяем лёгким
  // запросом без данных заявки, чтобы не ждать тайм-аут на каждом фото.
  var zayavkaEndpoint = '';
  var zayavkaEndpointProbe = null;

  // Цели Яндекс Метрики: клик по телефону и переход в услугу.
  // На демо счётчика нет, поэтому без window.ym эти вызовы ничего не делают.
  function metrikaGoal(name, params) {
    if (typeof window.ym === 'function') {
      window.ym(115171687, 'reachGoal', name, params || {});
    }
  }
  document.addEventListener('click', function (e) {
    var target = e.target;
    var link = target && target.closest ? target.closest('a[href]') : null;
    if (!link) return;
    var href = link.getAttribute('href') || '';
    var currentPage = location.pathname.split('/').pop() || 'index.html';
    if (href.indexOf('tel:') === 0) {
      metrikaGoal('phone_click');
    }
    var service = href.split(/[?#]/)[0];
    if (/^(zamena-ventsov|fundamenty|krovlya|fasady-okna)\.html$/.test(service) && service !== currentPage) {
      metrikaGoal('service_click', { service: service });
    }
  });

  var modal = document.getElementById('zayavkaModal');
  var zForm = document.getElementById('zayavkaForm');
  if (!modal || !zForm) return;
  var baFs = document.getElementById('baFs');
  var currentAction = 'estimate';
  var isSubmitting = false;
  var defaultMsgPlaceholder = zForm.querySelector('textarea[name="msg"]').getAttribute('placeholder') || '';
  var FORM_ACTIONS = {
    estimate: {
      eyebrow: 'Оценка',
      title: 'Получить оценку',
      desc: 'Опишите, что происходит с домом. Ильдар свяжется с вами в рабочее время, уточнит детали и подскажет, с чего начать.',
      msgLabel: 'Что происходит с домом',
      submit: 'Получить оценку',
      ok: 'Заявка отправлена. Ильдар свяжется с вами в течение часа в рабочее время (9:00–20:00).'
    },
    preliminary: {
      eyebrow: 'Предварительная оценка',
      title: 'Получить предварительную оценку',
      desc: 'Расскажите, что случилось с домом. Ильдар свяжется с вами, задаст уточняющие вопросы и подскажет, с чего начать. Предварительная консультация бесплатна.',
      msgLabel: 'Что происходит с домом',
      submit: 'Получить предварительную оценку',
      ok: 'Заявка отправлена. Ильдар свяжется с вами в течение часа в рабочее время (9:00–20:00).'
    },
    question: {
      eyebrow: 'Вопрос мастеру',
      title: 'Задать вопрос мастеру',
      desc: 'Напишите, что хотите уточнить по дому или работам. Это форма обращения, а не чат. Сообщение придёт Ильдару, он свяжется с вами в рабочее время.',
      msgLabel: 'Ваш вопрос',
      placeholder: 'Напишите вопрос о вашем доме или предстоящих работах',
      submit: 'Отправить вопрос',
      ok: 'Вопрос отправлен. Ильдар свяжется с вами в рабочее время.'
    },
    similar: {
      eyebrow: 'Похожий объект',
      title: 'Обсудить похожий объект',
      desc: 'Расскажите, что происходит с вашим домом. Ильдар свяжется с вами, уточнит детали и подскажет, подходит ли похожее решение.',
      msgLabel: 'Что происходит с домом',
      submit: 'Обсудить похожий объект',
      ok: 'Заявка отправлена. Ильдар свяжется с вами в течение часа в рабочее время (9:00–20:00).'
    },
    inspection: {
      eyebrow: 'Осмотр',
      title: 'Пригласить специалиста на осмотр',
      desc: 'Напишите, где находится дом и что нужно осмотреть. Ильдар свяжется с вами и уточнит детали. Первичный визуальный осмотр в Перми и ближайших районах бесплатный. Подробное техническое обследование и выезд на удалённые объекты согласовываются отдельно.',
      msgLabel: 'Где находится дом и что осмотреть',
      placeholder: 'Например: Пермь, район Лядов, деревянный дом, проседает угол',
      submit: 'Пригласить на осмотр',
      ok: 'Заявка отправлена. Ильдар свяжется с вами в течение часа в рабочее время (9:00–20:00).'
    },
    photos: {
      eyebrow: 'Фотографии дома',
      title: 'Отправить фотографии дома',
      desc: 'Расскажите, что произошло с домом. Можно прикрепить фотографии: Ильдар посмотрит снимки, задаст уточняющие вопросы и предложит возможные варианты ремонта. Без фотографий заявку тоже можно отправить.',
      msgLabel: 'Что произошло с домом',
      placeholder: 'Например: просел угол дома, на фото видно состояние венцов',
      submit: 'Отправить заявку',
      ok: 'Заявка отправлена. Ильдар получит её в MAX и свяжется с вами в рабочее время (9:00–20:00).'
    }
  };

  var photos = [];
  var photoSeq = 0;
  var photoNotice = '';
  var photoNoticeError = false;

  var photosField = modal.querySelector('[data-form-photos]');
  var photosInput = modal.querySelector('[data-photos-input]');
  var photosList = modal.querySelector('[data-photos-list]');
  var photosMsg = modal.querySelector('[data-photos-msg]');

  function formatSize(bytes) {
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' КБ';
    return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' МБ';
  }

  function shortName(name) {
    var s = String(name || 'фото');
    return s.length > 42 ? s.slice(0, 39) + '…' : s;
  }

  function nameWithExtension(name, ext) {
    var base = String(name || 'photo').replace(/\.[^.]+$/, '');
    if (!base) base = 'photo';
    return base.slice(0, 120) + '.' + ext;
  }

  function photoKind(file) {
    var name = String(file.name || '').toLowerCase();
    var ext = name.indexOf('.') >= 0 ? name.split('.').pop() : '';
    var mime = String(file.type || '').toLowerCase();
    if (ext === 'jpg' || ext === 'jpeg' || mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
    if (ext === 'png' || mime === 'image/png') return 'png';
    if (ext === 'heic' || ext === 'heif' || mime === 'image/heic' || mime === 'image/heif') return 'heic';
    return '';
  }

  function updatePhotoMessage() {
    if (!photosMsg) return;
    var busy = photos.some(function (p) { return p.status === 'processing'; });
    if (busy) {
      photosMsg.textContent = 'Готовим фотографии перед отправкой…';
      photosMsg.classList.remove('is-error');
    } else if (photoNotice) {
      photosMsg.textContent = photoNotice;
      photosMsg.classList.toggle('is-error', photoNoticeError);
    } else if (photos.length) {
      photosMsg.textContent = 'Готово к отправке: ' + photos.length + ' из ' + MAX_PHOTOS + ' фото.';
      photosMsg.classList.remove('is-error');
    } else {
      photosMsg.textContent = '';
      photosMsg.classList.remove('is-error');
    }
    updateSubmitState();
  }

  function updateSubmitState() {
    var submit = zForm.querySelector('button[type="submit"]');
    if (!submit) return;
    submit.disabled = isSubmitting || photos.some(function (p) { return p.status === 'processing'; });
  }

  function renderPhotos() {
    if (!photosList) return;
    photosList.innerHTML = '';
    photos.forEach(function (p) {
      var item = document.createElement('li');
      item.className = 'zayavka__photo' + (p.status === 'processing' ? ' is-processing' : '');
      var thumb = document.createElement('div');
      thumb.className = 'zayavka__photo-thumb';
      if (p.previewUrl) {
        var img = document.createElement('img');
        img.src = p.previewUrl;
        img.alt = '';
        thumb.appendChild(img);
      } else {
        thumb.textContent = p.status === 'processing' ? '…' : (p.heic ? 'HEIC' : 'Фото');
      }
      var info = document.createElement('div');
      info.className = 'zayavka__photo-info';
      var name = document.createElement('span');
      name.className = 'zayavka__photo-name';
      name.textContent = p.displayName;
      var meta = document.createElement('span');
      meta.className = 'zayavka__photo-meta';
      if (p.status === 'processing') {
        meta.textContent = 'Готовим к отправке…';
      } else if (p.compressed) {
        meta.textContent = 'Подготовлено: ' + formatSize(p.blob.size) + ' вместо ' + formatSize(p.originalSize);
      } else if (p.converted) {
        meta.textContent = 'Подготовлено: ' + formatSize(p.blob.size);
      } else {
        meta.textContent = formatSize(p.blob.size);
      }
      info.appendChild(name);
      info.appendChild(meta);
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'zayavka__photo-remove';
      remove.setAttribute('aria-label', 'Удалить фото ' + p.displayName);
      remove.textContent = '×';
      remove.addEventListener('click', function () { removePhoto(p.id); });
      item.appendChild(thumb);
      item.appendChild(info);
      item.appendChild(remove);
      photosList.appendChild(item);
    });
    updatePhotoMessage();
  }

  function removePhoto(id) {
    var index = -1;
    photos.forEach(function (p, i) { if (p.id === id) index = i; });
    if (index < 0) return;
    var entry = photos[index];
    if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    photos.splice(index, 1);
    photoNotice = '';
    photosField.classList.remove('is-err');
    renderPhotos();
  }

  function clearPhotos() {
    photos.forEach(function (p) {
      if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
    });
    photos = [];
    photoNotice = '';
    photoNoticeError = false;
    if (photosInput) photosInput.value = '';
    photosField.classList.remove('is-err');
    renderPhotos();
  }

  function releaseImage(img) {
    if (img && typeof img.close === 'function') {
      try { img.close(); } catch (e) {}
    }
  }

  function decodeImage(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () {
          return createImageBitmap(file);
        });
      } catch (e) {
        return createImageBitmap(file);
      }
    }
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve, reject) {
      if (!canvas.toBlob) { reject(new Error('canvas.toBlob unavailable')); return; }
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob); else reject(new Error('canvas.toBlob failed'));
      }, type, quality);
    });
  }

  function compressImage(img, file, kind) {
    var width = img.width || img.naturalWidth || 0;
    var height = img.height || img.naturalHeight || 0;
    if (!width || !height) {
      releaseImage(img);
      return Promise.reject(new Error('image size unavailable'));
    }
    var tooWide = Math.max(width, height) > MAX_PHOTO_SIDE;
    var heavy = file.size > COMPRESS_FROM_BYTES;
    if (kind !== 'heic' && !tooWide && !heavy) {
      var previewUrl = URL.createObjectURL(file);
      releaseImage(img);
      // На Android выбранный файл может быть ссылкой на системное хранилище.
      // Читаем его в память сразу: тогда отправка не зависит от того, сколько
      // таких ссылок браузер сможет держать открытыми одновременно.
      return file.arrayBuffer().then(function (buffer) {
        return {
          blob: new Blob([buffer], { type: file.type || 'image/jpeg' }),
          name: file.name,
          previewUrl: previewUrl,
          compressed: false,
          converted: false
        };
      }).catch(function (error) {
        URL.revokeObjectURL(previewUrl);
        throw error;
      });
    }

    var initialScale = Math.min(1, MAX_PHOTO_SIDE / Math.max(width, height));
    var quality = 0.86;
    var scale = initialScale;
    var lastBlob = null;
    var rounds = 5;
    var current = 0;

    function next() {
      if (current >= rounds) {
        releaseImage(img);
        if (lastBlob && lastBlob.size <= MAX_PHOTO_BYTES) {
          return Promise.resolve({
            blob: lastBlob,
            name: nameWithExtension(file.name, 'jpg'),
            previewUrl: URL.createObjectURL(lastBlob),
            compressed: lastBlob.size < file.size,
            converted: true
          });
        }
        return Promise.reject(new Error('compressed photo still too large'));
      }
      current += 1;
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      var ctx = canvas.getContext('2d');
      if (!ctx) {
        releaseImage(img);
        return Promise.reject(new Error('canvas unavailable'));
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      try {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      } catch (e) {
        releaseImage(img);
        return Promise.reject(new Error('draw failed'));
      }
      return canvasToBlob(canvas, 'image/jpeg', quality).then(function (blob) {
        lastBlob = blob;
        canvas.width = 0;
        canvas.height = 0;
        if (blob.size <= MAX_PHOTO_BYTES) {
          releaseImage(img);
          return {
            blob: blob,
            name: nameWithExtension(file.name, 'jpg'),
            previewUrl: URL.createObjectURL(blob),
            compressed: blob.size < file.size,
            converted: true
          };
        }
        quality = Math.max(0.5, quality - 0.1);
        scale *= 0.8;
        return next();
      });
    }
    return next().catch(function (error) {
      releaseImage(img);
      throw error;
    });
  }

  function preparePhoto(file, kind) {
    var decode = kind === 'heic'
      ? decodeImage(file).catch(function () { return null; })
      : decodeImage(file);
    return Promise.resolve(decode).then(function (img) {
      if (!img) {
        // Браузер не умеет раскрывать HEIC: небольшой исходник MAX принимает как есть.
        return file.arrayBuffer().then(function (buffer) {
          return {
            blob: new Blob([buffer], { type: file.type || 'image/heic' }),
            name: nameWithExtension(file.name, 'heic'),
            previewUrl: null,
            compressed: false,
            converted: false,
            heic: true
          };
        });
      }
      return compressImage(img, file, kind);
    }).then(function (result) {
      result.heic = kind === 'heic';
      return result;
    });
  }

  function handlePhotoFiles(fileList) {
    var incoming = Array.prototype.slice.call(fileList || []);
    if (!photosInput) return;
    photosInput.value = '';
    if (!incoming.length) return;
    photoNotice = '';
    photoNoticeError = false;
    photosField.classList.remove('is-err');

    var remaining = MAX_PHOTOS - photos.length;
    if (remaining <= 0) {
      photoNotice = 'Уже выбрано 5 фотографий. Удалите ненужные, чтобы добавить другие.';
      photoNoticeError = true;
      renderPhotos();
      return;
    }

    var errors = [];
    if (incoming.length > remaining) {
      errors.push('Можно не больше 5 фотографий: лишние файлы не добавлены.');
    }
    var accepted = [];
    incoming.slice(0, remaining).forEach(function (file) {
      var kind = photoKind(file);
      if (!kind) {
        errors.push('Файл «' + shortName(file.name) + '»: поддерживаются только JPG, PNG и HEIC.');
        return;
      }
      if (file.size > MAX_PHOTO_BYTES) {
        errors.push('Файл «' + shortName(file.name) + '» больше 10 МБ.');
        return;
      }
      if (!file.size) {
        errors.push('Файл «' + shortName(file.name) + '» пустой.');
        return;
      }
      var duplicate = photos.some(function (p) {
        return p.originalName === file.name && p.originalSize === file.size;
      });
      if (duplicate) {
        errors.push('Файл «' + shortName(file.name) + '» уже добавлен.');
        return;
      }
      var entry = {
        id: ++photoSeq,
        originalName: file.name || 'фото',
        originalSize: file.size,
        displayName: shortName(file.name),
        status: 'processing',
        blob: null,
        name: '',
        previewUrl: null,
        compressed: false,
        converted: false,
        heic: kind === 'heic'
      };
      photos.push(entry);
      accepted.push({ entry: entry, file: file, kind: kind });
    });

    if (errors.length) {
      photoNotice = errors.join(' ');
      photoNoticeError = true;
    }
    renderPhotos();

    var index = 0;
    function next() {
      if (index >= accepted.length) {
        if (errors.length) {
          photoNotice = errors.join(' ');
          photoNoticeError = true;
        }
        renderPhotos();
        return;
      }
      var item = accepted[index++];
      return preparePhoto(item.file, item.kind).then(function (result) {
        if (!photos.some(function (p) { return p.id === item.entry.id; })) {
          if (result.previewUrl) URL.revokeObjectURL(result.previewUrl);
          return;
        }
        item.entry.blob = result.blob;
        item.entry.name = result.name;
        item.entry.previewUrl = result.previewUrl;
        item.entry.compressed = result.compressed;
        item.entry.converted = result.converted;
        item.entry.heic = result.heic;
        item.entry.status = 'ready';
      }).catch(function () {
        var bad = photos.filter(function (p) { return p.id === item.entry.id; })[0];
        if (bad && bad.previewUrl) URL.revokeObjectURL(bad.previewUrl);
        photos = photos.filter(function (p) { return p.id !== item.entry.id; });
        errors.push('Не удалось подготовить фото «' + shortName(item.file.name) + '». Попробуйте выбрать его ещё раз или другое фото.');
      }).then(function () {
        renderPhotos();
        return next();
      });
    }
    next();
  }

  function setFormAction(action) {
    var cfg = FORM_ACTIONS[action] || FORM_ACTIONS.estimate;
    currentAction = FORM_ACTIONS[action] ? action : 'estimate';
    var eyebrow = modal.querySelector('[data-form-eyebrow]');
    var title = modal.querySelector('#zayavkaTitle');
    var desc = modal.querySelector('[data-form-desc]');
    var msgLabel = modal.querySelector('[data-form-msg-label]');
    var msg = zForm.querySelector('textarea[name="msg"]');
    var btn = zForm.querySelector('button[type="submit"]');
    var okMsg = zForm.querySelector('.zayavka__ok');
    var failMsg = zForm.querySelector('.zayavka__fail');
    if (eyebrow) eyebrow.textContent = cfg.eyebrow;
    if (title) title.textContent = cfg.title;
    if (desc) desc.textContent = cfg.desc;
    if (msgLabel) msgLabel.textContent = cfg.msgLabel;
    if (msg) msg.setAttribute('placeholder', cfg.placeholder || defaultMsgPlaceholder);
    if (btn) { btn.textContent = cfg.submit; btn.hidden = false; }
    if (okMsg) { okMsg.textContent = cfg.ok; okMsg.hidden = true; }
    if (failMsg) failMsg.hidden = true;
    if (photosField) photosField.classList.remove('is-err');
    photoNotice = '';
    photoNoticeError = false;
    renderPhotos();
  }

  function clearConsent() {
    var consent = zForm.querySelector('input[name="consent"]');
    var agreeBox = zForm.querySelector('.zayavka__agree');
    if (consent) consent.checked = false;
    if (agreeBox) agreeBox.classList.remove('is-err');
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-open-form]'), function (b) {
    b.addEventListener('click', function (e) {
      e.preventDefault();
      setFormAction(b.getAttribute('data-form-action') || 'estimate');
      // Согласие даётся заново для каждой новой заявки, а не переносится из прошлой.
      clearConsent();
      modal.classList.add('is-open');
      document.body.style.overflow = 'hidden';
      var f = modal.querySelector('input[name="name"]');
      if (f) f.focus();
    });
  });

  function closeForm() { modal.classList.remove('is-open'); document.body.style.overflow = ''; }
  var closeButton = modal.querySelector('[data-close-form]');
  if (closeButton) closeButton.addEventListener('click', closeForm);
  modal.addEventListener('click', function (e) { if (e.target === modal) closeForm(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (modal.classList.contains('is-open')) closeForm();
    if (baFs && baFs.classList.contains('is-open')) { baFs.classList.remove('is-open'); document.body.style.overflow = ''; }
  });

  if (photosInput) {
    photosInput.addEventListener('change', function () { handlePhotoFiles(photosInput.files); });
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var requestOptions = options || {};
      var controller = null;
      var timer = null;
      var finished = false;
      function finish() {
        if (finished) return false;
        finished = true;
        if (timer) clearTimeout(timer);
        return true;
      }
      if (typeof AbortController === 'function') {
        controller = new AbortController();
        requestOptions.signal = controller.signal;
        timer = setTimeout(function () {
          try { controller.abort(); } catch (e) {}
          if (!finish()) return;
          var timeoutError = new Error('timeout');
          timeoutError.isTimeout = true;
          reject(timeoutError);
        }, timeoutMs);
      }
      fetch(url, requestOptions).then(function (response) {
        if (!finish()) return;
        resolve(response);
      }, function (error) {
        if (!finish()) return;
        reject(error);
      });
    });
  }

  function probeZayavkaEndpoint(base) {
    return fetchWithTimeout(base, { method: 'GET', mode: 'cors', cache: 'no-store' }, ZAYAVKA_PROBE_TIMEOUT_MS)
      .then(function (response) {
        // Так Worker отвечает на GET /v2. Любой другой ответ означает,
        // что запрос попал не в Worker, и использовать этот адрес нельзя.
        if (!response || response.status !== 405) throw new Error('not a Worker');
        return base;
      })
      .catch(function () { return ''; });
  }

  function chooseZayavkaEndpoint() {
    if (zayavkaEndpointProbe) return zayavkaEndpointProbe;
    zayavkaEndpointProbe = new Promise(function (resolve) {
      var left = ZAYAVKA_WEBHOOKS.length;
      var done = false;
      ZAYAVKA_WEBHOOKS.forEach(function (base) {
        probeZayavkaEndpoint(base).then(function (okBase) {
          if (done) return;
          if (okBase) {
            done = true;
            zayavkaEndpoint = okBase;
            resolve(okBase);
            return;
          }
          left -= 1;
          if (left === 0) {
            // Оба пробных запроса не прошли. Не запоминаем этот результат:
            // при следующей попытке отправим заявку и проверим адреса заново.
            zayavkaEndpointProbe = null;
            resolve('');
          }
        });
      });
    });
    return zayavkaEndpointProbe;
  }

  function zayavkaCandidates() {
    var list = ZAYAVKA_WEBHOOKS.slice();
    if (zayavkaEndpoint) {
      list = [zayavkaEndpoint].concat(list.filter(function (base) { return base !== zayavkaEndpoint; }));
    }
    return list;
  }

  function requestZayavka(makeRequest, timeoutMs, onFallback) {
    var list = zayavkaCandidates();
    var index = 0;
    var lastError = null;
    function attempt() {
      if (index >= list.length) return Promise.reject(lastError || new Error('network error'));
      var base = list[index];
      index += 1;
      if (index > 1 && typeof onFallback === 'function') onFallback(base);
      return makeRequest(base, timeoutMs).then(function (value) {
        zayavkaEndpoint = base;
        return value;
      }, function (error) {
        lastError = error;
        // Ошибка 4xx (кроме 429) означает, что запрос дошёл до Worker
        // и отклонён по существу. Повторять его на другом адресе бессмысленно.
        if (error && error.noFallback) throw error;
        return attempt();
      });
    }
    return attempt();
  }

  function uploadPreparedPhoto(photo, consentVersion, onFallback) {
    var data = new FormData();
    data.append('consentVersion', consentVersion);
    data.append('photos', photo.blob, photo.name);
    return requestZayavka(function (base, timeoutMs) {
      return fetchWithTimeout(base + '/photo', { method: 'POST', body: data }, timeoutMs).then(function (response) {
        return response.json().catch(function () { return null; }).then(function (result) {
          if (!response.ok || !result || result.ok !== true || typeof result.token !== 'string') {
            var error = new Error('photo upload failed');
            error.status = response.status;
            if (response.status >= 400 && response.status < 500 && response.status !== 429) error.noFallback = true;
            throw error;
          }
          return result.token;
        });
      });
    }, ZAYAVKA_PHOTO_TIMEOUT_MS, onFallback);
  }

  zForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.target;
    var valid = true;
    Array.prototype.forEach.call(form.querySelectorAll('input[required]:not([type="checkbox"]):not([type="file"]), textarea[required]'), function (inp) {
      var empty = !inp.value.trim();
      inp.classList.toggle('is-err', empty);
      if (empty) valid = false;
    });
    var consent = form.querySelector('input[name="consent"]');
    var agreeBox = form.querySelector('.zayavka__agree');
    var consentGiven = !!(consent && consent.checked);
    agreeBox.classList.toggle('is-err', !consentGiven);
    if (!consentGiven) valid = false;

    var cfg = FORM_ACTIONS[currentAction] || FORM_ACTIONS.estimate;
    var readyPhotos = photos.filter(function (p) { return p.status === 'ready'; });
    if (!valid) return;
    if (photos.some(function (p) { return p.status === 'processing'; })) {
      photoNotice = 'Дождитесь окончания подготовки фотографий.';
      photoNoticeError = false;
      renderPhotos();
      return;
    }
    if (isSubmitting) return;

    var btn = form.querySelector('button[type="submit"]');
    var okMsg = form.querySelector('.zayavka__ok');
    var failMsg = form.querySelector('.zayavka__fail');
    failMsg.hidden = true;
    var consentVersion = form.querySelector('[name="consentVersion"]').value;
    var payload = {
      name: form.querySelector('[name="name"]').value.trim(),
      contact: form.querySelector('[name="contact"]').value.trim(),
      msg: form.querySelector('[name="msg"]').value.trim(),
      sentAt: new Date().toISOString(),
      page: location.href,
      action: currentAction,
      actionTitle: cfg.title,
      consentVersion: consentVersion
    };
    var photoTokens = [];
    // Лёгкая проверка адресов запущена ещё при открытии страницы.
    // К моменту нажатия кнопки она обычно уже завершена.
    var chain = chooseZayavkaEndpoint().catch(function () { return ''; });
    readyPhotos.forEach(function (p, index) {
      chain = chain.then(function () {
        btn.textContent = 'Отправляем фото ' + (index + 1) + ' из ' + readyPhotos.length + '…';
        return uploadPreparedPhoto(p, consentVersion, function () {
          btn.textContent = 'Связь прервалась, пробуем запасной адрес…';
        }).then(function (token) {
          photoTokens.push(token);
        });
      });
    });

    isSubmitting = true;
    if (readyPhotos.length) btn.textContent = 'Отправляем фото 1 из ' + readyPhotos.length + '…';
    else btn.textContent = 'Отправляем…';
    updateSubmitState();
    chain.then(function () {
      btn.textContent = readyPhotos.length ? 'Собираем заявку…' : 'Отправляем…';
      if (photoTokens.length) payload.photoTokens = photoTokens;
      return requestZayavka(function (base, timeoutMs) {
        return fetchWithTimeout(base, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }, timeoutMs).then(function (response) {
          return response.json().catch(function () { return null; }).then(function (result) {
            if (response.ok && result && result.ok === true) return result;
            var error = new Error('delivery not confirmed');
            error.status = response.status;
            if (response.status >= 400 && response.status < 500 && response.status !== 429) error.noFallback = true;
            throw error;
          });
        });
      }, ZAYAVKA_SUBMIT_TIMEOUT_MS, function () {
        btn.textContent = 'Связь прервалась, пробуем запасной адрес…';
      });
    }).then(function (result) {
      btn.hidden = true;
      if (result.photoWarning) {
        okMsg.textContent = 'Заявка отправлена, но Ильдар получил не все фотографии: ' + result.photos + ' из ' + result.requestedPhotos + '. Позвоните нам или отправьте оставшиеся фото ещё раз.';
      } else {
        okMsg.textContent = cfg.ok;
      }
      okMsg.hidden = false;
      if (window._apxl && window._apxl.sendEvent) {
        window._apxl.sendEvent({ type: 'reachGoal', id: 6779980, goalName: 'lead_form_submit' });
      }
      if (typeof window.ym === 'function') {
        window.ym(115171687, 'reachGoal', 'lead_form_submit');
      }
      clearPhotos();
      clearConsent();
    }).catch(function () {
      failMsg.hidden = false;
    }).finally(function () {
      isSubmitting = false;
      btn.textContent = cfg.submit;
      updateSubmitState();
    });
  });

  setFormAction('estimate');
  chooseZayavkaEndpoint();
})();
