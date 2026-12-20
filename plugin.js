/*
 * DLNA для Lampa
 * --------------
 * Добавляет в Lampa раздел DLNA: просмотр папок DLNA/UPnP MediaServer,
 * поиск по видео, технические характеристики файла и запуск в плеере Lampa.
 *
 * Плагин работает через companion-шлюз dlna_gateway.py: большинство
 * DLNA-серверов (включая MiniDLNA) не отдают CORS-заголовки, поэтому браузер
 * не может напрямую читать их ответы ContentDirectory.
 *
 * Настройки: Lampa → Настройки → DLNA.
 */
(function () {
    'use strict';

    if (window.lampa_dlna_ready) return;
    window.lampa_dlna_ready = true;

    var PLUGIN_ID = 'lampa_dlna';
    var SCREEN_ID = 'lampa_dlna_screen';
    var STYLE_ID = 'lampa_dlna_style';

    var KEY_GATEWAY = 'lampa_dlna_gateway';
    var KEY_SERVER = 'lampa_dlna_server';
    var KEY_AUTO_SUBS = 'lampa_dlna_auto_subtitles';

    // Плагин не привязан к конкретному серверу. Если plugin.js загружен
    // самим шлюзом (http://<host>:8099/plugin.js), адрес шлюза определяется
    // автоматически. Иначе пользователь указывает шлюз и DLNA-сервер
    // в настройках. Пустой адрес DLNA-сервера означает «взять значение
    // по умолчанию из запущенного шлюза».
    var SCRIPT_GATEWAY = '';
    try {
        var scriptSource = document.currentScript && document.currentScript.src || '';
        SCRIPT_GATEWAY = scriptSource.replace(/[?#].*$/, '').replace(/\/plugin\.js$/i, '');
    } catch (error) {}

    var DEFAULT_GATEWAY = SCRIPT_GATEWAY;
    var DEFAULT_SERVER = '';
    var GATEWAY_PLACEHOLDER = 'http://192.168.1.100:8099';
    var SERVER_PLACEHOLDER = 'http://192.168.1.100:8200';

    // Необязательные человекочитаемые названия для известных файлов.
    var FRIENDLY_TITLES = [
        {
            test: /watchmen.*2009/i,
            titles: {
                ru: 'Хранители (Watchmen), 2009',
                en: 'Watchmen (2009)'
            }
        }
    ];

    // Чтобы найти файл по русскому названию, хотя DLNA показывает имя файла.
    var SEARCH_ALIASES = [
        { test: /^хранител/i, query: 'Watchmen' }
    ];

    var SVG = {
        menu: '<svg width="44" height="44" viewBox="0 0 44 44" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
            '<rect x="4.5" y="8" width="35" height="24" rx="5.5" stroke="currentColor" stroke-width="2.4"/>' +
            '<path d="M13 38h18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>' +
            '<path d="M18 15.5v9l8-4.5-8-4.5Z" fill="currentColor"/>' +
            '</svg>',

        search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">' +
            '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5"/></svg>',

        film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">' +
            '<rect x="3" y="5" width="18" height="14" rx="3"/>' +
            '<path d="M10 9.2v5.6l5-2.8-5-2.8Z" fill="currentColor" stroke="none"/></svg>',

        folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h6.5A2.5 2.5 0 0 1 20.5 9.5v8A2.5 2.5 0 0 1 18 20H5.5A2.5 2.5 0 0 1 3 17.5v-10Z"/></svg>',

        play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
            '<path d="M8 5.5v13l11-6.5-11-6.5Z"/></svg>',

        back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M19 12H5m0 0 6-6m-6 6 6 6"/></svg>',

        retry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M20 11a8 8 0 0 0-14.9-4M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.9 4M20 20v-4h-4"/></svg>',

        warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M12 3.5 22 20H2L12 3.5Z"/><path d="M12 9.5v5"/><circle cx="12" cy="17.2" r=".7" fill="currentColor" stroke="none"/></svg>'
    };

    var CSS = [
        '.lampa-dlna { position: relative; width: 100%; }',
        '.lampa-dlna__screen {',
        '    --ld-accent: #6ed6ff;',
        '    --ld-accent-soft: rgba(110, 214, 255, 0.13);',
        '    position: relative;',
        '    box-sizing: border-box;',
        '    min-height: 100%;',
        '    padding: 3.6em 4.5em 4em;',
        '    overflow: hidden;',
        '    color: #fff;',
        '    line-height: 1.4;',
        '}',
        '.lampa-dlna__screen::before {',
        '    content: "";',
        '    position: absolute;',
        '    top: -19em;',
        '    right: -13em;',
        '    width: 54em;',
        '    height: 54em;',
        '    border-radius: 50%;',
        '    background: var(--ld-accent);',
        '    opacity: 0.1;',
        '    filter: blur(3em);',
        '    pointer-events: none;',
        '}',
        '.lampa-dlna__screen::after {',
        '    content: "";',
        '    position: absolute;',
        '    right: 7%;',
        '    bottom: 6%;',
        '    width: 21em;',
        '    height: 21em;',
        '    border: 1px solid var(--ld-accent);',
        '    border-radius: 50%;',
        '    opacity: 0.09;',
        '    pointer-events: none;',
        '}',
        '.lampa-dlna__screen > * { position: relative; z-index: 1; }',
        '.lampa-dlna__hero { max-width: 76em; margin-bottom: 1.6em; }',
        '.lampa-dlna__kicker {',
        '    display: flex;',
        '    align-items: center;',
        '    flex-wrap: wrap;',
        '    color: var(--ld-accent);',
        '    font-size: 1.05em;',
        '    font-weight: 700;',
        '    letter-spacing: 0.14em;',
        '    line-height: 1.5;',
        '    text-transform: uppercase;',
        '}',
        '.lampa-dlna__kicker-dot {',
        '    display: inline-block;',
        '    flex: 0 0 auto;',
        '    width: 0.58em;',
        '    height: 0.58em;',
        '    margin-right: 0.8em;',
        '    border-radius: 50%;',
        '    background: var(--ld-accent);',
        '    box-shadow: 0 0 1em var(--ld-accent);',
        '}',
        '.lampa-dlna__title {',
        '    max-width: 22em;',
        '    margin: 0.3em 0 0.12em;',
        '    color: #fff;',
        '    font-size: 3.7em;',
        '    font-weight: 700;',
        '    line-height: 1.1;',
        '    letter-spacing: -0.02em;',
        '    overflow-wrap: break-word;',
        '    word-break: break-word;',
        '}',
        '.lampa-dlna__subtitle {',
        '    margin-top: 0.45em;',
        '    color: rgba(255, 255, 255, 0.62);',
        '    font-size: 1.32em;',
        '    line-height: 1.45;',
        '    overflow-wrap: break-word;',
        '    word-break: break-word;',
        '}',
        '.lampa-dlna__path {',
        '    margin-top: 0.8em;',
        '    color: rgba(255, 255, 255, 0.38);',
        '    font-size: 1.02em;',
        '    line-height: 1.45;',
        '    overflow-wrap: break-word;',
        '    word-break: break-word;',
        '}',
        '.lampa-dlna__filename {',
        '    margin-top: 0.5em;',
        '    color: rgba(255, 255, 255, 0.48);',
        '    font-size: 1.14em;',
        '    line-height: 1.45;',
        '    overflow-wrap: break-word;',
        '    word-break: break-word;',
        '}',
        '.lampa-dlna__list { max-width: 76em; margin-top: 1.4em; }',
        '.lampa-dlna__item {',
        '    display: flex;',
        '    align-items: center;',
        '    box-sizing: border-box;',
        '    width: 100%;',
        '    margin-bottom: 0.78em;',
        '    padding: 1.05em 1.35em;',
        '    border: 1px solid rgba(255, 255, 255, 0.1);',
        '    border-radius: 1.1em;',
        '    background: rgba(17, 24, 34, 0.62);',
        '    cursor: pointer;',
        '    transition: background-color 0.18s, border-color 0.18s, box-shadow 0.18s, transform 0.18s;',
        '}',
        '.lampa-dlna__item.focus,',
        '.lampa-dlna__item.is-focused {',
        '    border-color: var(--ld-accent);',
        '    background: linear-gradient(90deg, var(--ld-accent-soft), rgba(255, 255, 255, 0.055));',
        '    box-shadow: 0 0 2em rgba(0, 0, 0, 0.24);',
        '    transform: translateX(0.35em);',
        '}',
        '.lampa-dlna__item--primary {',
        '    border-color: rgba(110, 214, 255, 0.42);',
        '    background: linear-gradient(90deg, rgba(110, 214, 255, 0.14), rgba(17, 24, 34, 0.62));',
        '}',
        '.lampa-dlna__item-icon {',
        '    display: flex;',
        '    flex: 0 0 auto;',
        '    align-items: center;',
        '    justify-content: center;',
        '    width: 3.25em;',
        '    height: 3.25em;',
        '    margin-right: 1.3em;',
        '    border-radius: 0.82em;',
        '    background: rgba(255, 255, 255, 0.07);',
        '    color: var(--ld-accent);',
        '    transition: background-color 0.18s, color 0.18s;',
        '}',
        '.lampa-dlna__item-icon svg { display: block; width: 1.9em; height: 1.9em; }',
        '.lampa-dlna__item.is-focused .lampa-dlna__item-icon,',
        '.lampa-dlna__item.focus .lampa-dlna__item-icon { background: var(--ld-accent); color: #09141d; }',
        '.lampa-dlna__item-body { flex: 1 1 auto; min-width: 0; }',
        '.lampa-dlna__item-title {',
        '    color: #fff;',
        '    font-size: 1.55em;',
        '    font-weight: 600;',
        '    line-height: 1.3;',
        '    overflow-wrap: break-word;',
        '    word-break: break-word;',
        '}',
        '.lampa-dlna__item-filename {',
        '    margin-top: 0.3em;',
        '    color: rgba(255, 255, 255, 0.38);',
        '    font-size: 1em;',
        '    line-height: 1.4;',
        '    overflow-wrap: break-word;',
        '    word-break: break-word;',
        '}',
        '.lampa-dlna__item-meta {',
        '    margin-top: 0.32em;',
        '    color: rgba(255, 255, 255, 0.55);',
        '    font-size: 1.06em;',
        '    line-height: 1.45;',
        '    overflow-wrap: break-word;',
        '    word-break: break-word;',
        '}',
        '.lampa-dlna__chips {',
        '    display: flex;',
        '    flex-wrap: wrap;',
        '    margin-top: 0.55em;',
        '    margin-left: -0.3em;',
        '}',
        '.lampa-dlna__chip {',
        '    display: inline-flex;',
        '    align-items: center;',
        '    margin: 0.25em 0.45em 0.1em 0.3em;',
        '    padding: 0.22em 0.75em;',
        '    border: 1px solid rgba(255, 255, 255, 0.15);',
        '    border-radius: 99px;',
        '    background: rgba(255, 255, 255, 0.055);',
        '    color: rgba(255, 255, 255, 0.78);',
        '    font-size: 0.95em;',
        '    font-weight: 600;',
        '    line-height: 1.5;',
        '    white-space: nowrap;',
        '}',
        '.lampa-dlna__chip--accent {',
        '    border-color: var(--ld-accent);',
        '    background: var(--ld-accent-soft);',
        '    color: var(--ld-accent);',
        '}',
        '.lampa-dlna__item-arrow {',
        '    flex: 0 0 auto;',
        '    margin-left: 0.8em;',
        '    color: rgba(255, 255, 255, 0.27);',
        '    font-size: 2em;',
        '    font-weight: 300;',
        '    line-height: 1;',
        '}',
        '.lampa-dlna__item.is-focused .lampa-dlna__item-arrow,',
        '.lampa-dlna__item.focus .lampa-dlna__item-arrow { color: var(--ld-accent); }',
        '.lampa-dlna__section-title {',
        '    margin: 1.9em 0 0.85em;',
        '    color: rgba(255, 255, 255, 0.42);',
        '    font-size: 1.02em;',
        '    font-weight: 700;',
        '    letter-spacing: 0.13em;',
        '    text-transform: uppercase;',
        '}',
        '.lampa-dlna__tech {',
        '    display: flex;',
        '    flex-wrap: wrap;',
        '    max-width: 76em;',
        '    margin: 0.3em 0 0 -0.3em;',
        '}',
        '.lampa-dlna__tech .lampa-dlna__chip {',
        '    margin: 0.35em 0.55em 0.1em 0.3em;',
        '    padding: 0.38em 0.9em;',
        '    font-size: 1.08em;',
        '}',
        '.lampa-dlna__subnote {',
        '    max-width: 58em;',
        '    margin-top: 1em;',
        '    padding-left: 0.9em;',
        '    border-left: 0.18em solid var(--ld-accent);',
        '    color: rgba(255, 255, 255, 0.72);',
        '    font-size: 1.14em;',
        '    line-height: 1.5;',
        '}',
        '.lampa-dlna__subnote--warn {',
        '    border-left-color: #ffb45e;',
        '    color: rgba(255, 224, 184, 0.88);',
        '}',
        '.lampa-dlna__note {',
        '    max-width: 54em;',
        '    margin-top: 1.8em;',
        '    color: rgba(255, 255, 255, 0.45);',
        '    font-size: 1.14em;',
        '    line-height: 1.55;',
        '}',
        '.lampa-dlna__loading {',
        '    display: flex;',
        '    align-items: center;',
        '    margin-top: 2.2em;',
        '    color: rgba(255, 255, 255, 0.68);',
        '    font-size: 1.4em;',
        '}',
        '.lampa-dlna__spinner {',
        '    display: inline-block;',
        '    box-sizing: border-box;',
        '    width: 2.1em;',
        '    height: 2.1em;',
        '    margin-right: 1em;',
        '    border: 0.22em solid rgba(255, 255, 255, 0.14);',
        '    border-top-color: var(--ld-accent);',
        '    border-radius: 50%;',
        '    animation: lampa-dlna-spin 0.85s linear infinite;',
        '}',
        '@keyframes lampa-dlna-spin { to { transform: rotate(360deg); } }',
        '.lampa-dlna__state {',
        '    box-sizing: border-box;',
        '    max-width: 70em;',
        '    margin-top: 1.2em;',
        '    padding: 2.2em 2.4em;',
        '    border: 1px solid rgba(255, 255, 255, 0.12);',
        '    border-radius: 1.1em;',
        '    background: rgba(17, 24, 34, 0.55);',
        '}',
        '.lampa-dlna__state--error { border-color: rgba(255, 145, 120, 0.38); background: rgba(90, 35, 30, 0.24); }',
        '.lampa-dlna__state-icon { width: 2.6em; height: 2.6em; margin-bottom: 0.7em; color: var(--ld-accent); }',
        '.lampa-dlna__state--error .lampa-dlna__state-icon { color: #ff9b7d; }',
        '.lampa-dlna__state-icon svg { width: 100%; height: 100%; display: block; }',
        '.lampa-dlna__state-title { font-size: 2em; font-weight: 700; line-height: 1.25; }',
        '.lampa-dlna__state-text { margin-top: 0.55em; color: rgba(255, 255, 255, 0.74); font-size: 1.32em; line-height: 1.5; overflow-wrap: break-word; word-break: break-word; }',
        '.lampa-dlna__state-hint { margin-top: 0.8em; color: rgba(255, 255, 255, 0.48); font-size: 1.12em; line-height: 1.55; overflow-wrap: break-word; word-break: break-word; }',
        '@media (max-width: 720px) {',
        '    .lampa-dlna__screen { padding: 2.8em 1.8em 3em; }',
        '    .lampa-dlna__title { font-size: 2.9em; }',
        '    .lampa-dlna__item { padding: 0.95em 1em; }',
        '    .lampa-dlna__item-icon { width: 2.8em; height: 2.8em; margin-right: 1em; }',
        '    .lampa-dlna__item-title { font-size: 1.4em; }',
        '}'
    ].join('\n');

    function tr(key) {
        return Lampa.Lang.translate(key);
    }

    function registerLang() {
        Lampa.Lang.add({
            lampa_dlna_title: { ru: 'DLNA', en: 'DLNA' },
            lampa_dlna_kicker: { ru: 'DLNA · медиатека', en: 'DLNA · media library' },
            lampa_dlna_gateway_label: { ru: 'Адрес шлюза', en: 'Gateway URL' },
            lampa_dlna_gateway_desc: { ru: 'Адрес локального шлюза dlna_gateway.py, например http://192.168.1.100:8099. Можно оставить пустым, если plugin.js загружен с этого шлюза', en: 'URL of your local dlna_gateway.py, e.g. http://192.168.1.100:8099. Leave empty if plugin.js is loaded from this gateway' },
            lampa_dlna_server_label: { ru: 'Адрес DLNA-сервера', en: 'DLNA server URL' },
            lampa_dlna_server_desc: { ru: 'Адрес вашего MiniDLNA или другого DLNA/UPnP медиасервера, например http://192.168.1.100:8200. Можно оставить пустым, если шлюз уже настроен на нужный сервер', en: 'Your MiniDLNA or other DLNA/UPnP media server, e.g. http://192.168.1.100:8200. Leave empty if the gateway already has a default server' },
            lampa_dlna_gateway_missing: { ru: 'Шлюз DLNA не настроен. Откройте «Настройки → DLNA» и укажите адрес локального шлюза dlna_gateway.py и вашего DLNA-сервера.', en: 'DLNA gateway is not configured. Open “Settings → DLNA” and enter the address of your local dlna_gateway.py and your DLNA server.' },
            lampa_dlna_auto_subs_label: { ru: 'Автовыбор субтитров по таймингу', en: 'Automatic timed subtitles' },
            lampa_dlna_auto_subs_desc: { ru: 'Язык берётся из настроек субтитров Lampa (по умолчанию — язык интерфейса). Если озвучка на этом языке — включать forced-дорожку на участках без голоса; если нет — полную дорожку того же языка', en: 'Uses the subtitle language from Lampa settings (defaults to the interface language). If the audio is in that language, enable the forced track where voice is missing; otherwise enable the full track in that language' },
            lampa_dlna_loading: { ru: 'Подключение к DLNA-серверу…', en: 'Connecting to the DLNA server…' },
            lampa_dlna_loading_folder: { ru: 'Загружаем содержимое папки…', en: 'Loading folder contents…' },
            lampa_dlna_searching: { ru: 'Ищем видео на сервере…', en: 'Searching for videos on the server…' },
            lampa_dlna_root_sub: { ru: 'Медиатека DLNA', en: 'DLNA media library' },
            lampa_dlna_search_action: { ru: 'Поиск по видео', en: 'Search videos' },
            lampa_dlna_search_action_meta: { ru: 'Найти фильм или файл по названию', en: 'Find a movie or file by title' },
            lampa_dlna_search_again: { ru: 'Изменить запрос', en: 'Change query' },
            lampa_dlna_search_again_meta: { ru: 'Ввести другой поисковый запрос', en: 'Enter another search query' },
            lampa_dlna_all_action: { ru: 'Все видео', en: 'All videos' },
            lampa_dlna_all_action_meta: { ru: 'Показать все видеофайлы на сервере', en: 'Show all video files on the server' },
            lampa_dlna_back_action: { ru: 'Назад', en: 'Back' },
            lampa_dlna_back_action_meta: { ru: 'Вернуться к предыдущему экрану', en: 'Return to the previous screen' },
            lampa_dlna_search_prompt: { ru: 'Поиск по DLNA', en: 'Search DLNA' },
            lampa_dlna_found: { ru: 'Найдено: ', en: 'Found: ' },
            lampa_dlna_search_title: { ru: 'Поиск', en: 'Search' },
            lampa_dlna_search_query_title: { ru: 'Поиск: ', en: 'Search: ' },
            lampa_dlna_search_empty: { ru: 'Ничего не найдено', en: 'Nothing found' },
            lampa_dlna_search_empty_hint: { ru: 'Попробуйте изменить запрос. DLNA показывает имена файлов, а не русские названия фильмов.', en: 'Try another query. DLNA shows file names rather than localized movie titles.' },
            lampa_dlna_empty_folder: { ru: 'Здесь нет видеофайлов', en: 'No video files here' },
            lampa_dlna_empty_folder_hint: { ru: 'Выберите другую папку или воспользуйтесь поиском.', en: 'Choose another folder or use search.' },
            lampa_dlna_counts_folders: { ru: 'Папок: ', en: 'Folders: ' },
            lampa_dlna_counts_videos: { ru: 'Видео: ', en: 'Videos: ' },
            lampa_dlna_folder: { ru: 'Папка', en: 'Folder' },
            lampa_dlna_folder_items: { ru: 'объектов: ', en: 'items: ' },
            lampa_dlna_error_title: { ru: 'Не удалось открыть DLNA', en: 'Could not open DLNA' },
            lampa_dlna_error_hint: { ru: 'Проверьте адрес шлюза и DLNA-сервера в разделе «Настройки → DLNA». Убедитесь, что dlna_gateway.py запущен.', en: 'Check the gateway and DLNA server addresses in “Settings → DLNA”. Make sure dlna_gateway.py is running.' },
            lampa_dlna_retry: { ru: 'Повторить', en: 'Retry' },
            lampa_dlna_retry_meta: { ru: 'Попробовать подключиться ещё раз', en: 'Try connecting again' },
            lampa_dlna_detail_kicker: { ru: 'DLNA · видеофайл', en: 'DLNA · video file' },
            lampa_dlna_filename: { ru: 'Файл: ', en: 'File: ' },
            lampa_dlna_watch_best: { ru: 'Смотреть в лучшем качестве', en: 'Watch in the best quality' },
            lampa_dlna_direct: { ru: 'Оригинал', en: 'Original' },
            lampa_dlna_direct_suffix: { ru: 'без перекодирования', en: 'no re-encode' },
            lampa_dlna_direct_note: { ru: 'Оригинальный поток идёт напрямую с DLNA-сервера. Качество не снижается, а декодированием и обработкой изображения занимается телевизор.', en: 'The original stream goes directly from the DLNA server. Quality is not reduced; the TV handles decoding and picture processing.' },
            lampa_dlna_subs_auto_forced: { ru: 'Субтитры: на участках без озвучки автоматически включится дорожка «forced» — ', en: 'Subtitles: the “forced” track is enabled automatically where voiceover is absent — ' },
            lampa_dlna_subs_auto_full: { ru: 'Озвучка не на языке субтитров — автоматически включится полная дорожка: ', en: 'Audio is not in the subtitle language — the full track is enabled automatically: ' },
            lampa_dlna_subs_auto_fallback: { ru: 'Субтитров на нужном языке нет — автоматически включится запасная дорожка: ', en: 'No subtitles in the preferred language — falling back to: ' },
            lampa_dlna_resume_continue: { ru: 'Вы остановились на {time} — воспроизведение продолжится с этого места.', en: 'You stopped at {time} — playback will continue from there.' },
            lampa_dlna_resume_ask: { ru: 'Вы остановились на {time} — Lampa спросит, продолжить ли с этого места.', en: 'You stopped at {time} — Lampa will ask whether to continue from there.' },
            lampa_dlna_resume_again: { ru: 'Вы остановились на {time}, но в настройках Lampa выбрано «Начать с начала».', en: 'You stopped at {time}, but Lampa is set to start from the beginning.' },
            lampa_dlna_quality_section: { ru: 'Воспроизведение', en: 'Playback' },
            lampa_dlna_tech_section: { ru: 'Характеристики файла', en: 'File details' },
            lampa_dlna_no_resource: { ru: 'У этого файла нет доступной видеоссылки', en: 'This file has no playable video URL' },
            lampa_dlna_play_error: { ru: 'Не удалось запустить видео', en: 'Could not start playback' },
            lampa_dlna_searching_devices: { ru: 'Поиск DLNA-серверов в локальной сети…', en: 'Searching for DLNA servers on the local network…' },
            lampa_dlna_choose_server_title: { ru: 'Выберите DLNA-сервер', en: 'Choose a DLNA server' },
            lampa_dlna_choose_server_subtitle: { ru: 'В сети найдено несколько DLNA-серверов. Выберите, какой использовать.', en: 'Several DLNA servers were found. Choose one to use.' },
            lampa_dlna_discover_action: { ru: 'Найти DLNA-серверы', en: 'Find DLNA servers' },
            lampa_dlna_discover_action_meta: { ru: 'Автоматический поиск DLNA-серверов в локальной сети', en: 'Search for DLNA servers on the local network automatically' },
            lampa_dlna_discover_again: { ru: 'Искать серверы снова', en: 'Search for servers again' },
            lampa_dlna_no_servers_found: { ru: 'DLNA-серверы не найдены. Проверьте, что сервер включён и находится в той же локальной сети.', en: 'No DLNA servers found. Make sure the server is on and connected to the same local network.' },
            lampa_dlna_unit_h: { ru: ' ч ', en: ' h ' },
            lampa_dlna_unit_m: { ru: ' мин ', en: ' min ' },
            lampa_dlna_unit_s: { ru: ' с', en: ' s' },
            lampa_dlna_fps_unit: { ru: ' кадр/с', en: ' fps' },
            lampa_dlna_bit_unit: { ru: ' бит', en: ' bit' },
            lampa_dlna_bits_value: { ru: '{n} бит', en: '{n}-bit' },
            lampa_dlna_subtitles_word: { ru: 'Субтитры', en: 'Subtitles' },
            lampa_dlna_size_b: { ru: 'Б', en: 'B' },
            lampa_dlna_size_kb: { ru: 'КБ', en: 'KB' },
            lampa_dlna_size_mb: { ru: 'МБ', en: 'MB' },
            lampa_dlna_size_gb: { ru: 'ГБ', en: 'GB' },
            lampa_dlna_size_tb: { ru: 'ТБ', en: 'TB' },
            lampa_dlna_mbps: { ru: ' Мбит/с', en: ' Mbps' },
            lampa_dlna_kbps: { ru: ' Кбит/с', en: ' kbps' },
            lampa_dlna_channel_mono: { ru: 'моно', en: 'mono' },
            lampa_dlna_watch_original: { ru: 'Запустить оригинал', en: 'Play original' },
            lampa_dlna_device_unsupported_note: { ru: 'Устройство может не поддерживать {codec}. Видео не перекодируется — если оригинал не запустится, выберите другой плеер или устройство.', en: 'This device may not support {codec}. Video is not transcoded — if the original fails to play, use another player or device.' },
            lampa_dlna_lang_rus: { ru: 'Русские', en: 'Russian' },
            lampa_dlna_lang_ukr: { ru: 'Украинские', en: 'Ukrainian' },
            lampa_dlna_lang_eng: { ru: 'Английские', en: 'English' },
            lampa_dlna_lang_deu: { ru: 'Немецкие', en: 'German' },
            lampa_dlna_lang_fra: { ru: 'Французские', en: 'French' },
            lampa_dlna_lang_spa: { ru: 'Испанские', en: 'Spanish' },
            lampa_dlna_lang_ita: { ru: 'Итальянские', en: 'Italian' },
            lampa_dlna_lang_pol: { ru: 'Польские', en: 'Polish' },
            lampa_dlna_lang_por: { ru: 'Португальские', en: 'Portuguese' },
            lampa_dlna_lang_tur: { ru: 'Турецкие', en: 'Turkish' },
            lampa_dlna_lang_zho: { ru: 'Китайские', en: 'Chinese' },
            lampa_dlna_lang_jpn: { ru: 'Японские', en: 'Japanese' },
            lampa_dlna_lang_kor: { ru: 'Корейские', en: 'Korean' }
        });
    }

    function injectStyle() {
        if (document.getElementById(STYLE_ID)) return;

        var style = document.createElement('style');
        style.id = STYLE_ID;
        style.type = 'text/css';
        style.appendChild(document.createTextNode(CSS));
        document.head.appendChild(style);
    }

    function normalizeUrl(value) {
        value = String(value || '').replace(/^\s+|\s+$/g, '');
        if (!value) return '';
        if (value.indexOf('://') < 0) value = 'http://' + value;
        return value.replace(/\/+$/g, '');
    }

    function gatewayUrl() {
        return normalizeUrl(Lampa.Storage.field(KEY_GATEWAY)) || DEFAULT_GATEWAY;
    }

    function serverUrl() {
        return normalizeUrl(Lampa.Storage.field(KEY_SERVER)) || DEFAULT_SERVER;
    }

    function uiLanguageCode() {
        return String(Lampa.Storage.get('language', 'ru') || 'ru').toLowerCase().split(/[-_]/)[0];
    }

    function decimalSeparator() {
        // В этих языках интерфейса Lampa принята десятичная запятая.
        return ['ru', 'uk', 'be', 'de', 'fr', 'es', 'it', 'pt', 'pl', 'ro', 'bg', 'cs', 'tr'].indexOf(uiLanguageCode()) >= 0 ? ',' : '.';
    }

    function registerSettings() {
        Lampa.SettingsApi.addComponent({
            component: PLUGIN_ID,
            name: tr('lampa_dlna_title'),
            icon: SVG.menu
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: {
                name: KEY_GATEWAY,
                type: 'input',
                values: '',
                default: DEFAULT_GATEWAY,
                placeholder: DEFAULT_GATEWAY || GATEWAY_PLACEHOLDER
            },
            field: {
                name: tr('lampa_dlna_gateway_label'),
                description: tr('lampa_dlna_gateway_desc')
            }
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: {
                name: KEY_SERVER,
                type: 'input',
                values: '',
                default: DEFAULT_SERVER,
                placeholder: DEFAULT_SERVER || SERVER_PLACEHOLDER
            },
            field: {
                name: tr('lampa_dlna_server_label'),
                description: tr('lampa_dlna_server_desc')
            }
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: {
                name: KEY_AUTO_SUBS,
                type: 'trigger',
                default: true
            },
            field: {
                name: tr('lampa_dlna_auto_subs_label'),
                description: tr('lampa_dlna_auto_subs_desc')
            }
        });
    }

    function prettyTitle(raw) {
        raw = raw == null ? '' : String(raw);

        for (var i = 0; i < FRIENDLY_TITLES.length; i++) {
            if (FRIENDLY_TITLES[i].test.test(raw)) {
                var titles = FRIENDLY_TITLES[i].titles || {};
                var local = uiLanguageCode();
                return titles[local] || titles.en || raw;
            }
        }

        return raw;
    }

    function resolveSearchQuery(query) {
        var text = String(query || '').replace(/^\s+|\s+$/g, '');

        for (var i = 0; i < SEARCH_ALIASES.length; i++) {
            if (SEARCH_ALIASES[i].test.test(text)) return SEARCH_ALIASES[i].query;
        }

        return text;
    }

    function formatSize(bytes) {
        bytes = Number(bytes);
        if (!bytes || bytes <= 0 || !isFinite(bytes)) return '';

        var units = [
            tr('lampa_dlna_size_b'),
            tr('lampa_dlna_size_kb'),
            tr('lampa_dlna_size_mb'),
            tr('lampa_dlna_size_gb'),
            tr('lampa_dlna_size_tb')
        ];
        var index = 0;
        var value = bytes;

        while (value >= 1024 && index < units.length - 1) {
            value = value / 1024;
            index++;
        }

        if (index === 0) return Math.round(value) + ' ' + units[index];

        if (value >= 100) return value.toFixed(0) + ' ' + units[index];

        return value.toFixed(1).replace('.', decimalSeparator()) + ' ' + units[index];
    }

    function formatDuration(seconds) {
        seconds = Number(seconds);
        if (!isFinite(seconds) || seconds < 0) return '';

        var total = Math.round(seconds);
        var hours = Math.floor(total / 3600);
        var minutes = Math.floor((total % 3600) / 60);
        var secs = total % 60;
        var text = '';

        if (hours > 0) {
            text += hours + tr('lampa_dlna_unit_h') + minutes + tr('lampa_dlna_unit_m');
            return text.replace(/^\s+|\s+$/g, '');
        }

        if (minutes > 0) {
            return (minutes + tr('lampa_dlna_unit_m') + secs + tr('lampa_dlna_unit_s')).replace(/^\s+|\s+$/g, '');
        }

        return secs + tr('lampa_dlna_unit_s').replace(/^\s+/, '');
    }

    function formatBitrate(bitrate) {
        bitrate = Number(bitrate);
        if (!bitrate || bitrate <= 0) return '';

        if (bitrate >= 1000000) return (bitrate / 1000000).toFixed(1).replace('.', decimalSeparator()) + tr('lampa_dlna_mbps');

        return Math.round(bitrate / 1000) + tr('lampa_dlna_kbps');
    }

    function formatFps(rate) {
        if (!rate) return '';

        var parts = String(rate).split('/');
        var value = parts.length === 2 ? Number(parts[0]) / Number(parts[1]) : Number(rate);

        if (!isFinite(value) || value <= 0) return '';

        var rounded = Math.round(value * 1000) / 1000;
        return String(rounded).replace('.', decimalSeparator());
    }

    function resolutionTag(width, height) {
        width = Number(width);
        if (!width) return '';

        if (width >= 3500) return '4K';
        if (width >= 1800) return '1080p';
        if (width >= 1200) return '720p';

        return width + (height ? '×' + height : '');
    }

    function codecHintsFromTitle(title) {
        title = String(title || '');
        var hints = [];

        if (/\bhdr(10)?\b|hdr10|bt\.?2020/i.test(title)) hints.push('HDR');
        if (/x265|hevc|h\.?265/i.test(title)) hints.push('HEVC');
        else if (/av1/i.test(title)) hints.push('AV1');
        else if (/x264|h\.?264|avc/i.test(title)) hints.push('H.264');

        return hints;
    }

    function videoChips(item) {
        var chips = [];
        var tag = resolutionTag(item.width, item.height);

        if (tag) chips.push({ text: tag, accent: true });

        var hints = codecHintsFromTitle(item.title);
        for (var i = 0; i < hints.length; i++) {
            chips.push({ text: hints[i], accent: hints[i] === 'HDR' });
        }

        return chips;
    }

    function parseDateValue(value) {
        if (!value) return 0;
        var time = Date.parse(value);
        return isNaN(time) ? 0 : time;
    }

    function sortByTitle(items) {
        return items.slice().sort(function (a, b) {
            return String(a.title || '').localeCompare(String(b.title || ''), 'ru');
        });
    }

    function sortVideosNewest(items) {
        return items.slice().sort(function (a, b) {
            var da = Number(a.dateTimestamp) || parseDateValue(a.date);
            var db = Number(b.dateTimestamp) || parseDateValue(b.date);
            if (db !== da) return db - da;
            return String(a.title || '').localeCompare(String(b.title || ''), 'ru');
        });
    }

    function isVideoCategory(item) {
        return /^(video|видео|movies?|фильм|кино|video clips?)(\s|$)/i.test(String(item.title || ''));
    }

    function sortRootFolders(items) {
        return items.slice().sort(function (a, b) {
            var pa = (a.isContainer && isVideoCategory(a)) ? 0 : 1;
            var pb = (b.isContainer && isVideoCategory(b)) ? 0 : 1;
            if (pa !== pb) return pa - pb;
            return String(a.title || '').localeCompare(String(b.title || ''), 'ru');
        });
    }

    function apiGet(path, params, onSuccess, onError) {
        var query = [];

        for (var key in params) {
            if (Object.prototype.hasOwnProperty.call(params, key) && params[key] !== null && typeof params[key] !== 'undefined') {
                query.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(params[key])));
            }
        }

        var url = gatewayUrl() + path + (query.length ? '?' + query.join('&') : '');
        var xhr = new XMLHttpRequest();
        var finished = false;

        function fail(message) {
            if (finished) return;
            finished = true;
            onError(message || 'Ошибка запроса', xhr.status);
        }

        xhr.open('GET', url, true);
        xhr.timeout = 30000;

        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4 || finished) return;

            var data = null;
            try {
                data = JSON.parse(xhr.responseText);
            } catch (error) {
                data = null;
            }

            if (xhr.status >= 200 && xhr.status < 300 && data && data.ok !== false) {
                finished = true;
                onSuccess(data);
            } else {
                fail((data && data.error) ? data.error : 'HTTP ' + xhr.status);
            }
        };

        xhr.onerror = function () {
            fail('Нет связи со шлюзом ' + gatewayUrl());
        };
        xhr.ontimeout = function () {
            fail('Шлюз не ответил вовремя: ' + gatewayUrl());
        };
        xhr.onabort = function () {
            finished = true;
        };

        try {
            xhr.send();
        } catch (error) {
            fail('Ошибка запроса: ' + error.message);
        }

        return xhr;
    }

    var PROBE_CACHE = {};

    function timelineForUrl(url) {
        if (!url || !Lampa.Timeline || typeof Lampa.Timeline.view !== 'function') return null;
        if (!Lampa.Utils || typeof Lampa.Utils.hash !== 'function') return null;

        // Соль отделяет записи DLNA от тайм-кодов онлайн-плагинов Lampa.
        var hash = Lampa.Utils.hash('lampa_dlna|' + url);
        return Lampa.Timeline.view(hash);
    }

    function formatClock(seconds) {
        var total = Math.max(0, Math.floor(Number(seconds) || 0));
        var hours = Math.floor(total / 3600);
        var minutes = Math.floor((total % 3600) / 60);
        var secs = total % 60;

        return (hours < 10 ? '0' : '') + hours + ':' +
            (minutes < 10 ? '0' : '') + minutes + ':' +
            (secs < 10 ? '0' : '') + secs;
    }

    function resumeNoteFor(item) {
        var view = timelineForUrl(item.url);

        if (!view || !view.time || !view.percent || view.percent <= 0 || view.percent >= 95) return '';

        var time = formatClock(view.time);
        var mode = Lampa.Storage.field('player_timecode');

        if (mode === 'again') return tr('lampa_dlna_resume_again').replace('{time}', time);
        if (mode === 'ask') return tr('lampa_dlna_resume_ask').replace('{time}', time);

        return tr('lampa_dlna_resume_continue').replace('{time}', time);
    }

    // Автовыбор субтитров для текущего запуска плеера. Держим его несколько
    // секунд, чтобы пережить событие loaded() в Lampa, если у пользователя
    // включён глобальный автозапуск субтитров.
    var activeSubtitleAuto = null;

    function isTextSubtitle(sub) {
        var codec = String(sub && sub.codec || '').toLowerCase();
        return ['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd'].indexOf(codec) >= 0;
    }

    function isForcedSubtitle(sub) {
        return /forc|форс|принуд/i.test(String(sub && sub.title || ''));
    }

    // Канонические коды ISO 639-2, которые используют ffprobe/MKV.
    var LANGUAGE_CANONICAL = {
        ru: 'rus', rus: 'rus', russian: 'rus',
        uk: 'ukr', ukr: 'ukr', ua: 'ukr', ukrainian: 'ukr',
        en: 'eng', eng: 'eng', english: 'eng',
        de: 'deu', deu: 'deu', ger: 'deu', german: 'deu',
        fr: 'fra', fra: 'fra', fre: 'fra', french: 'fra',
        es: 'spa', spa: 'spa', spanish: 'spa',
        it: 'ita', ita: 'ita', italian: 'ita',
        pl: 'pol', pol: 'pol', polish: 'pol',
        pt: 'por', por: 'por', portuguese: 'por',
        tr: 'tur', tur: 'tur', turkish: 'tur',
        zh: 'zho', zho: 'zho', chi: 'zho', chinese: 'zho',
        ja: 'jpn', jpn: 'jpn', japanese: 'jpn',
        ko: 'kor', kor: 'kor', korean: 'kor',
        ar: 'ara', ara: 'ara', arabic: 'ara',
        he: 'heb', heb: 'heb', hebrew: 'heb',
        cs: 'ces', ces: 'ces', cze: 'ces', czech: 'ces',
        ro: 'ron', ron: 'ron', rum: 'ron', romanian: 'ron',
        bg: 'bul', bul: 'bul', bulgarian: 'bul',
        be: 'bel', bel: 'bel', belarusian: 'bel',
        kk: 'kaz', kaz: 'kaz', kazakh: 'kaz'
    };

    var LANGUAGE_ISO2 = {
        rus: 'ru', ukr: 'uk', eng: 'en', deu: 'de', fra: 'fr', spa: 'es', ita: 'it',
        pol: 'pl', por: 'pt', tur: 'tr', zho: 'zh', jpn: 'ja', kor: 'ko', ara: 'ar',
        heb: 'he', ces: 'cs', ron: 'ro', bul: 'bg', bel: 'be', kaz: 'kk'
    };

    function canonicalLanguage(code) {
        code = String(code || '').replace(/^\s+|\s+$/g, '').toLowerCase();
        if (!code) return '';
        if (LANGUAGE_CANONICAL[code]) return LANGUAGE_CANONICAL[code];
        var base = code.split(/[-_]/)[0];
        return LANGUAGE_CANONICAL[base] || base;
    }

    function preferredSubtitleLanguage() {
        // Язык субтитров из настроек Lampa; «auto» означает язык интерфейса.
        var selected = Lampa.Storage.field('subtitles_lang');
        var source = (selected && selected !== 'auto') ? selected : Lampa.Storage.get('language', 'ru');
        return canonicalLanguage(source);
    }

    function subtitleLanguageName(code) {
        var canonical = canonicalLanguage(code);
        var iso2 = LANGUAGE_ISO2[canonical];
        var key = iso2 ? 'lampa_dlna_lang_' + canonical : '';

        if (key && (uiLanguageCode() === 'ru' || uiLanguageCode() === 'en')) {
            var translated = tr(key);
            if (translated && translated !== key) return translated;
        }

        if (iso2) {
            var builtinKey = 'filter_lang_' + iso2;
            var builtin = Lampa.Lang.translate(builtinKey);
            if (builtin && builtin !== builtinKey) return builtin;
        }

        return code ? String(code).toUpperCase() : tr('lampa_dlna_subtitles_word');
    }

    function subtitleLabel(sub) {
        var language = subtitleLanguageName(sub.language);
        var title = String(sub.title || '').replace(/^\s+|\s+$/g, '');

        if (!title) return language;
        if (!sub.language) return title;

        return language + ' · ' + title;
    }

    function primaryAudioMatches(probe, language) {
        var audio = probe && probe.audio || [];
        if (!audio.length) return false;

        // HTML-плеер Lampa воспроизводит первую доступную аудиодорожку.
        return canonicalLanguage(audio[0].language) === language;
    }

    function fullSubtitleFrom(tracks) {
        var full = tracks.filter(function (sub) {
            return !isForcedSubtitle(sub) && !/\bsdh\b/i.test(String(sub.title || ''));
        });

        if (!full.length) {
            full = tracks.filter(function (sub) { return !isForcedSubtitle(sub); });
        }

        return full.length ? full[0] : (tracks.length ? tracks[0] : null);
    }

    /**
     * Универсальное правило (язык берётся из настроек субтитров Lampa,
     * по умолчанию — язык интерфейса):
     *  - озвучка на нужном языке + есть forced -> forced на участках без голоса;
     *  - озвучка на другом языке -> полная дорожка нужного языка;
     *  - дорожки нужного языка нет -> английская полная, затем любая полная.
     */
    function autoSubtitleDecision(entry) {
        if (!Lampa.Storage.field(KEY_AUTO_SUBS)) return null;
        if (!entry || !entry.probe) return null;

        var language = preferredSubtitleLanguage();
        if (!language) return null;

        var tracks = (entry.probe.subtitles || []).filter(isTextSubtitle);
        var preferred = tracks.filter(function (sub) {
            return canonicalLanguage(sub.language) === language;
        });

        if (primaryAudioMatches(entry.probe, language)) {
            var forced = preferred.filter(isForcedSubtitle);
            return forced.length ? { sub: forced[0], reason: 'forced' } : null;
        }

        if (preferred.length) {
            return { sub: fullSubtitleFrom(preferred), reason: 'full' };
        }

        // Мягкий запасной вариант: английские полные субтитры, если их нет — любые полные.
        if (language !== 'eng') {
            var english = tracks.filter(function (sub) { return canonicalLanguage(sub.language) === 'eng'; });
            if (english.length) return { sub: fullSubtitleFrom(english), reason: 'fallback' };
        }

        var anyFull = tracks.filter(function (sub) {
            return !isForcedSubtitle(sub) && !/\bsdh\b/i.test(String(sub.title || ''));
        });

        if (anyFull.length) return { sub: anyFull[0], reason: 'fallback' };

        return null;
    }

    function autoSubtitleFor(entry) {
        var decision = autoSubtitleDecision(entry);
        return decision ? decision.sub : null;
    }

    function buildSubtitleList(entry, autoTrack) {
        var tracks = ((entry.probe && entry.probe.subtitles) || []).filter(isTextSubtitle);
        var list = [];
        var autoIndex = autoTrack ? Number(autoTrack.index) : null;

        function addTrack(sub) {
            list.push({
                index: Number(sub.index),
                label: subtitleLabel(sub),
                language: sub.language || '',
                url: gatewayUrl() + '/api/subtitle?server=' + encodeURIComponent(serverUrl()) +
                    '&url=' + encodeURIComponent(entry.item.url) + '&index=' + encodeURIComponent(String(sub.index))
            });
        }

        if (autoTrack) addTrack(autoTrack);
        for (var i = 0; i < tracks.length; i++) {
            if (autoIndex !== null && Number(tracks[i].index) === autoIndex) continue;
            addTrack(tracks[i]);
        }

        return list;
    }

    function subtitleAutoNote(entry) {
        var decision = autoSubtitleDecision(entry);
        if (!decision) return '';

        var key = decision.reason === 'forced' ? 'lampa_dlna_subs_auto_forced'
            : decision.reason === 'fallback' ? 'lampa_dlna_subs_auto_fallback'
            : 'lampa_dlna_subs_auto_full';

        return tr(key) + subtitleLabel(decision.sub);
    }

    /**
     * Включает выбранную дорожку в уже созданном Lampa.Player.
     * Использует публичные объекты PlayerVideo и его customSubs.
     */
    function applyActiveSubtitleAuto() {
        if (!activeSubtitleAuto) return;
        if (Date.now() > activeSubtitleAuto.until) {
            activeSubtitleAuto = null;
            return;
        }
        if (!Lampa.PlayerVideo || typeof Lampa.PlayerVideo.video !== 'function') return;

        var video = Lampa.PlayerVideo.video();
        if (!video || !video.customSubs || !video.customSubs.length) return;

        try {
            var data = Lampa.Player.playdata && Lampa.Player.playdata();
            if (data && data.url && data.url !== activeSubtitleAuto.url) return;
        } catch (error) {}

        var subs = video.customSubs;
        var chosen = null;
        var i;

        for (i = 0; i < subs.length; i++) {
            if (Number(subs[i].index) === Number(activeSubtitleAuto.index)) {
                chosen = subs[i];
                break;
            }
        }

        if (!chosen) return;

        for (i = 0; i < subs.length; i++) {
            if (subs[i] === chosen) continue;
            subs[i].selected = false;
            try { subs[i].mode = 'disabled'; } catch (error) {}
        }

        chosen.selected = true;
        chosen.mode = 'showing';

        if (typeof Lampa.PlayerVideo.subsview === 'function') Lampa.PlayerVideo.subsview(true);
    }

    function installSubtitleHooks() {
        Lampa.Player.listener.follow('ready', function () {
            applyActiveSubtitleAuto();
        });

        Lampa.Player.listener.follow('destroy', function () {
            activeSubtitleAuto = null;
        });

        if (Lampa.PlayerVideo && Lampa.PlayerVideo.listener) {
            // Это событие Lampa отправляет после loaded() и после custom().
            // Повторное применение перекрывает глобальный автовыбор из настроек.
            Lampa.PlayerVideo.listener.follow('subs', function () {
                applyActiveSubtitleAuto();
            });
        }
    }

    function getProbeVideo(probe) {
        return probe && probe.video && probe.video.length ? probe.video[0] : null;
    }

    function codecLabel(video) {
        var codec = String(video.codec || '').toLowerCase();
        var name = '';

        if (codec === 'hevc') name = 'HEVC';
        else if (codec === 'h264') name = 'H.264';
        else if (codec === 'av1') name = 'AV1';
        else if (codec === 'vp9') name = 'VP9';
        else name = codec ? codec.toUpperCase() : 'Видео';

        var profile = String(video.profile || '');

        if (/main 10/i.test(profile)) name += ' Main 10';
        else if (/main 12/i.test(profile)) name += ' Main 12';
        else if (/high 10/i.test(profile)) name += ' High 10';

        return name;
    }

    function hdrLabel(video) {
        var side = video.sideDataTypes || [];

        for (var i = 0; i < side.length; i++) {
            if (/DOVI/i.test(String(side[i]))) return 'Dolby Vision';
        }

        var transfer = String(video.colorTransfer || '').toLowerCase();

        if (transfer === 'smpte2084' || transfer === 'smpte-st-2084') return 'HDR10';
        if (transfer === 'arib-std-b67') return 'HLG';

        return '';
    }

    function mediaTypeSupported(contentTypes) {
        try {
            var probe = document.createElement('video');

            for (var i = 0; i < contentTypes.length; i++) {
                if (probe.canPlayType(contentTypes[i])) return true;
            }

            if (window.MediaSource && typeof window.MediaSource.isTypeSupported === 'function') {
                for (var j = 0; j < contentTypes.length; j++) {
                    if (window.MediaSource.isTypeSupported(contentTypes[j])) return true;
                }
            }
        } catch (error) {}

        return false;
    }

    /**
     * Грубая, но полезная проверка возможностей браузера/телевизора.
     * Возвращает 'supported', 'unsupported' или 'unknown'.
     */
    function deviceVideoCapability(video) {
        if (!video || !video.codec) return 'unknown';

        var codec = String(video.codec).toLowerCase();
        var pixFmt = String(video.pixFmt || '').toLowerCase();
        var candidates = [];

        if (codec === 'hevc') {
            if (/10|12/.test(pixFmt)) {
                candidates = ['video/mp4; codecs="hvc1.2.4.L153.B0"', 'video/mp4; codecs="hev1.2.4.L153.B0"'];
            } else {
                candidates = ['video/mp4; codecs="hvc1.1.6.L123.B0"', 'video/mp4; codecs="hev1.1.6.L123.B0"'];
            }
        } else if (codec === 'h264' || codec === 'avc1') {
            candidates = ['video/mp4; codecs="avc1.640033"', 'video/mp4; codecs="avc1.4d4033"'];
        } else if (codec === 'av1') {
            candidates = ['video/mp4; codecs="av01.0.12M.10.0.110.09.16.09.0"', 'video/mp4; codecs="av01.0.08M.08.0.110.09.16.09.0"'];
        } else {
            return 'unknown';
        }

        return mediaTypeSupported(candidates) ? 'supported' : 'unsupported';
    }

    function videoFormatLabel(video) {
        var parts = [codecLabel(video)];
        var hdr = hdrLabel(video);
        if (hdr) parts.push(hdr);
        return parts.join(' · ');
    }

    function channelLabel(channels) {
        if (channels === 1) return tr('lampa_dlna_channel_mono');
        if (channels === 2) return '2.0';
        if (channels === 6) return '5.1';
        if (channels === 8) return '7.1';
        return channels ? channels + 'ch' : '';
    }

    function audioSummary(audioTracks) {
        var groups = {};
        var order = [];

        for (var i = 0; i < audioTracks.length; i++) {
            var track = audioTracks[i];
            var label = String(track.codec || 'audio').toUpperCase();
            var channels = channelLabel(track.channels);
            if (channels) label += ' ' + channels;

            if (!groups[label]) {
                groups[label] = 0;
                order.push(label);
            }
            groups[label]++;
        }

        var parts = [];
        for (var j = 0; j < order.length; j++) {
            parts.push(order[j] + (groups[order[j]] > 1 ? ' ×' + groups[order[j]] : ''));
        }
        return parts.join(' · ');
    }

    function subtitleSummary(subtitles) {
        var codecs = [];
        for (var i = 0; i < subtitles.length; i++) {
            var raw = String(subtitles[i].codec || 'текст').toLowerCase();
            var codec = raw === 'subrip' ? 'SRT' : raw === 'ass' ? 'ASS' : raw === 'webvtt' ? 'WebVTT' : raw.toUpperCase();
            if (codecs.indexOf(codec) < 0) codecs.push(codec);
        }
        return codecs.join('/') + ' ×' + subtitles.length;
    }

    function detailChips(item, probe) {
        var chips = [];
        var video = getProbeVideo(probe);

        if (video) {
            chips.push({ text: codecLabel(video) });

            var hdr = hdrLabel(video);
            if (hdr) chips.push({ text: hdr, accent: true });

            if (video.width && video.height) chips.push({ text: video.width + '×' + video.height + (video.width >= 3500 ? ' · 4K' : '') });
            if (video.pixFmt && /10/.test(video.pixFmt)) chips.push({ text: tr('lampa_dlna_bits_value').replace('{n}', '10') });
            else if (video.pixFmt && /12/.test(video.pixFmt)) chips.push({ text: tr('lampa_dlna_bits_value').replace('{n}', '12') });

            var fps = formatFps(video.fps);
            if (fps) chips.push({ text: fps + tr('lampa_dlna_fps_unit') });

            if (probe.bitrate) chips.push({ text: formatBitrate(probe.bitrate) });
            if (probe.audio && probe.audio.length) chips.push({ text: audioSummary(probe.audio) });
            if (probe.subtitles && probe.subtitles.length) chips.push({ text: subtitleSummary(probe.subtitles) });
        } else {
            if (item.width && item.height) chips.push({ text: item.width + '×' + item.height + (item.width >= 3500 ? ' · 4K' : '') });
            if (item.durationSeconds) chips.push({ text: formatDuration(item.durationSeconds) });
            if (item.size) chips.push({ text: formatSize(item.size) });

            var hints = codecHintsFromTitle(item.title);
            for (var i = 0; i < hints.length; i++) chips.push({ text: hints[i], accent: hints[i] === 'HDR' });

            if (item.mime) chips.push({ text: item.mime });
        }

        return chips;
    }

    function directMeta(entry) {
        var video = getProbeVideo(entry.probe);
        var parts = [];

        if (video) {
            parts.push(codecLabel(video));

            var hdr = hdrLabel(video);
            if (hdr) parts.push(hdr);

            if (video.width && video.height) parts.push(video.width + '×' + video.height);
        } else {
            parts.push(tr('lampa_dlna_direct'));

            var w = Number(entry.item.width) || 0;
            var h = Number(entry.item.height) || 0;
            if (w && h) parts.push(w + '×' + h);
        }

        parts.push(tr('lampa_dlna_direct_suffix'));
        return parts.join(' · ');
    }

    function DlnaScreen(object) {
        var self = this;
        var destroyed = false;
        var loadToken = 0;
        var activeXhr = null;
        var device = null;
        var last = null;
        var lastSearchQuery = '';
        var stack = [{ type: 'browse', id: '0', title: tr('lampa_dlna_title') }];

        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 300 });
        var root = $('<div class="lampa-dlna"></div>');
        var view = $('<div class="lampa-dlna__screen" data-lampa-dlna="screen"></div>');

        function node(tag, className, text) {
            var item = $(document.createElement(tag));
            if (className) item.addClass(className);
            if (typeof text === 'string') item.text(text);
            return item;
        }

        function currentEntry() {
            return stack[stack.length - 1];
        }

        function deviceTitle() {
            return (device && device.friendlyName) ? device.friendlyName : tr('lampa_dlna_title');
        }

        function deviceModel() {
            if (!device) return '';

            if (/minidlna/i.test(device.modelName || '')) {
                return 'MiniDLNA' + (device.modelNumber ? ' ' + device.modelNumber : '');
            }

            return device.modelName || device.modelDescription || '';
        }

        function isRootEntry(entry) {
            return entry.type === 'browse' && entry.id === '0' && stack.length === 1;
        }

        function pathFor(upToIndex) {
            var titles = [];

            for (var i = 0; i <= upToIndex && i < stack.length; i++) {
                var entry = stack[i];

                if (entry.type === 'browse' && i === 0) titles.push(deviceTitle());
                else if (entry.type === 'browse') titles.push(entry.title || tr('lampa_dlna_folder'));
                else if (entry.type === 'all') titles.push(tr('lampa_dlna_all_action'));
                else if (entry.type === 'search') titles.push(tr('lampa_dlna_search_title'));
                else if (entry.type === 'detail') titles.push(prettyTitle(entry.item.title));
            }

            return titles.join(' / ');
        }

        function pageTitle(entry) {
            if (entry.type === 'browse') {
                return isRootEntry(entry) ? deviceTitle() : (entry.title || tr('lampa_dlna_folder'));
            }

            if (entry.type === 'all') return tr('lampa_dlna_all_action');
            if (entry.type === 'search') return tr('lampa_dlna_search_query_title') + '«' + entry.query + '»';
            if (entry.type === 'detail') return prettyTitle(entry.item.title);

            return tr('lampa_dlna_title');
        }

        function pageKicker(entry) {
            if (isRootEntry(entry)) return tr('lampa_dlna_kicker');
            if (entry.type === 'detail') return tr('lampa_dlna_detail_kicker');

            return tr('lampa_dlna_title') + ' · ' + deviceTitle();
        }

        function appendHero(title, subtitle, path) {
            var hero = node('div', 'lampa-dlna__hero');
            var kicker = node('div', 'lampa-dlna__kicker');
            kicker.append(node('span', 'lampa-dlna__kicker-dot'));
            kicker.append(node('span', '', pageKicker(currentEntry())));
            hero.append(kicker);
            hero.append(node('h1', 'lampa-dlna__title', title));

            if (subtitle) hero.append(node('div', 'lampa-dlna__subtitle', subtitle));
            if (path) hero.append(node('div', 'lampa-dlna__path', path));

            view.append(hero);
            return hero;
        }

        function isCurrentActivity() {
            var active = Lampa.Activity.active();
            return !destroyed && self.activity && active && active.activity === self.activity;
        }

        function isContentActive() {
            if (!isCurrentActivity()) return false;

            var enabled = Lampa.Controller.enabled();
            return !!(enabled && enabled.name === 'content');
        }

        function syncCollection() {
            var scrollHtml = scroll.render();
            var selectors = scrollHtml.find('.selector');

            if (!selectors.length) {
                Lampa.Controller.clear();
                return;
            }

            Lampa.Controller.collectionSet(scrollHtml);
            Lampa.Controller.collectionFocus(last && last.length ? last : false, scrollHtml);
        }

        function refreshFocus() {
            if (isContentActive()) syncCollection();
        }

        function markFocused($item) {
            view.find('.lampa-dlna__item.is-focused').removeClass('is-focused');
            $item.addClass('is-focused');
            last = $item;

            // Lampa.Scroll.update() выравнивает элемент по верху и может спрятать
            // заголовок экрана. Если элемент уже целиком виден, не прокручиваем.
            var element = $item[0];
            var scrollElement = scroll.render()[0];
            var itemRect = element.getBoundingClientRect();
            var scrollRect = scrollElement.getBoundingClientRect();
            var visibleBottom = Math.min(scrollRect.bottom, window.innerHeight);

            if (itemRect.top < scrollRect.top || itemRect.bottom > visibleBottom) {
                scroll.update($item);
            }
        }

        function bindSelectable($item, onEnter) {
            $item.on('hover:enter', function () {
                if (destroyed) return;
                onEnter();
            });

            $item.on('hover:focus', function () {
                markFocused($item);
            });

            $item.on('hover:hover', function () {
                markFocused($item);
            });

            $item.on('hover:blur', function () {
                $item.removeClass('is-focused');
            });
        }

        function createRow(options) {
            var $item = node('div', 'lampa-dlna__item selector');
            $item.attr('role', 'button');
            $item.attr('tabindex', '0');
            $item.attr('data-kind', options.kind || 'action');

            if (options.primary) $item.addClass('lampa-dlna__item--primary');

            $item.append(node('div', 'lampa-dlna__item-icon').html(SVG[options.icon] || SVG.film));

            var body = node('div', 'lampa-dlna__item-body');
            body.append(node('div', 'lampa-dlna__item-title', options.title || ''));

            if (options.filename) {
                body.append(node('div', 'lampa-dlna__item-filename', options.filename));
            }

            if (options.meta) {
                body.append(node('div', 'lampa-dlna__item-meta', options.meta));
            }

            if (options.chips && options.chips.length) {
                var chips = node('div', 'lampa-dlna__chips');

                for (var i = 0; i < options.chips.length; i++) {
                    var chip = options.chips[i];
                    var chipNode = node('span', 'lampa-dlna__chip', chip.text);
                    if (chip.accent) chipNode.addClass('lampa-dlna__chip--accent');
                    chips.append(chipNode);
                }

                body.append(chips);
            }

            $item.append(body);

            if (options.arrow !== false) {
                $item.append(node('div', 'lampa-dlna__item-arrow', '›'));
            }

            bindSelectable($item, options.onEnter);
            return $item;
        }

        function createMessage(icon, title, text, hint, error) {
            var state = node('div', 'lampa-dlna__state');
            if (error) state.addClass('lampa-dlna__state--error');

            state.append(node('div', 'lampa-dlna__state-icon').html(icon || SVG.film));
            state.append(node('div', 'lampa-dlna__state-title', title));

            if (text) state.append(node('div', 'lampa-dlna__state-text', text));
            if (hint) state.append(node('div', 'lampa-dlna__state-hint', hint));

            return state;
        }

        function videoMeta(item) {
            var parts = [];

            if (item.width && item.height) parts.push(item.width + '×' + item.height);
            else if (item.resolution) parts.push(item.resolution);

            if (item.durationSeconds) parts.push(formatDuration(item.durationSeconds));
            if (item.size) parts.push(formatSize(item.size));

            return parts.join(' · ');
        }

        function videoRow(item, playlistSource) {
            var display = prettyTitle(item.title);
            var raw = String(item.title || '');
            var items = playlistSource ? playlistSource.filter(function (entry) { return entry.kind === 'video' && entry.url; }) : [item];

            return createRow({
                kind: 'video',
                icon: 'film',
                title: display,
                filename: display !== raw ? raw : '',
                meta: videoMeta(item),
                chips: videoChips(item),
                onEnter: function () {
                    var playlist = [];

                    for (var i = 0; i < items.length; i++) {
                        playlist.push({
                            title: prettyTitle(items[i].title),
                            url: items[i].url,
                            timeline: timelineForUrl(items[i].url)
                        });
                    }

                    stack.push({
                        type: 'detail',
                        item: item,
                        playlist: playlist
                    });

                    loadEntry(currentEntry());
                }
            });
        }

        function folderRow(item) {
            var meta = tr('lampa_dlna_folder');

            if (typeof item.childCount === 'number') {
                meta += ' · ' + tr('lampa_dlna_folder_items') + item.childCount;
            }

            return createRow({
                kind: 'folder',
                icon: 'folder',
                title: String(item.title || tr('lampa_dlna_folder')),
                meta: meta,
                onEnter: function () {
                    stack.push({
                        type: 'browse',
                        id: item.id,
                        title: String(item.title || tr('lampa_dlna_folder'))
                    });

                    loadEntry(currentEntry());
                }
            });
        }

        function backRow() {
            return createRow({
                kind: 'back',
                icon: 'back',
                title: tr('lampa_dlna_back_action'),
                meta: tr('lampa_dlna_back_action_meta'),
                onEnter: goBack
            });
        }

        function searchRow(label, meta) {
            return createRow({
                kind: 'action',
                icon: 'search',
                title: label || tr('lampa_dlna_search_action'),
                meta: meta || tr('lampa_dlna_search_action_meta'),
                onEnter: promptSearch
            });
        }

        function allVideosRow() {
            return createRow({
                kind: 'action',
                icon: 'film',
                title: tr('lampa_dlna_all_action'),
                meta: tr('lampa_dlna_all_action_meta'),
                onEnter: function () {
                    stack.push({ type: 'all', title: tr('lampa_dlna_all_action') });
                    loadEntry(currentEntry());
                }
            });
        }

        function deviceBaseUrl(item) {
            return item && (item.baseURL || item.url) || '';
        }

        function discoveredDeviceMeta(item) {
            var parts = [];
            var model = item.modelName || '';

            if (/minidlna/i.test(model)) model = 'MiniDLNA' + (item.modelNumber ? ' ' + item.modelNumber : '');
            if (model) parts.push(model);

            var base = deviceBaseUrl(item);
            if (base) parts.push(base.replace(/^https?:\/\//, ''));

            return parts.join(' · ');
        }

        function chooseDiscoveredDevice(item, entry) {
            var base = deviceBaseUrl(item);

            if (!base) {
                renderError(entry, tr('lampa_dlna_no_servers_found'));
                return;
            }

            Lampa.Storage.set(KEY_SERVER, base);
            loadEntry(entry);
        }

        function renderServerChoice(entry, devices) {
            view.empty();
            appendHero(tr('lampa_dlna_choose_server_title'), tr('lampa_dlna_choose_server_subtitle'), '');

            var list = node('div', 'lampa-dlna__list');
            var first = null;

            for (var i = 0; i < devices.length; i++) {
                (function (item) {
                    var row = createRow({
                        kind: 'server',
                        icon: 'menu',
                        title: item.friendlyName || tr('lampa_dlna_title'),
                        meta: discoveredDeviceMeta(item),
                        onEnter: function () {
                            chooseDiscoveredDevice(item, entry);
                        }
                    });

                    if (!first) first = row;
                    list.append(row);
                })(devices[i]);
            }

            list.append(createRow({
                kind: 'action',
                icon: 'search',
                title: tr('lampa_dlna_discover_again'),
                meta: tr('lampa_dlna_discover_action_meta'),
                onEnter: function () {
                    runDiscovery(entry, false);
                }
            }));

            view.append(list);
            scroll.reset();
            last = first;
            refreshFocus();
        }

        function discoverRow() {
            return createRow({
                kind: 'action',
                icon: 'menu',
                title: tr('lampa_dlna_discover_action'),
                meta: tr('lampa_dlna_discover_action_meta'),
                onEnter: function () {
                    runDiscovery(currentEntry(), false);
                }
            });
        }

        function runDiscovery(entry, initial) {
            loadToken++;
            var token = loadToken;

            if (activeXhr) {
                try { activeXhr.abort(); } catch (error) {}
                activeXhr = null;
            }

            renderLoading(entry, tr('lampa_dlna_searching_devices'));

            var xhr = apiGet('/api/discover', { timeout: 2 }, function (response) {
                if (destroyed || token !== loadToken) return;
                activeXhr = null;

                var devices = response.devices || [];

                if (devices.length === 1) {
                    chooseDiscoveredDevice(devices[0], entry);
                } else if (devices.length > 1) {
                    renderServerChoice(entry, devices);
                } else {
                    if (!initial) Lampa.Noty.show(tr('lampa_dlna_no_servers_found'));
                    loadEntry(entry);
                }
            }, function (message) {
                if (destroyed || token !== loadToken) return;
                activeXhr = null;

                // Если SSDP недоступен, пробуем DLNA-сервер по умолчанию из шлюза.
                if (!initial) Lampa.Noty.show(message || tr('lampa_dlna_no_servers_found'));
                loadEntry(entry);
            });

            activeXhr = xhr;
        }

        function promptSearch() {
            var controller = Lampa.Controller.enabled().name;

            Lampa.Input.edit({
                title: tr('lampa_dlna_search_prompt'),
                value: lastSearchQuery || '',
                free: true,
                nosave: true,
                nomic: true,
                confirmOnly: true
            }, function (value) {
                Lampa.Controller.toggle(controller);

                value = String(value || '').replace(/^\s+|\s+$/g, '');
                if (!value) return;

                lastSearchQuery = value;
                stack.push({
                    type: 'search',
                    query: value,
                    remoteQuery: resolveSearchQuery(value),
                    title: tr('lampa_dlna_search_title')
                });

                loadEntry(currentEntry());
            });
        }

        function goBack() {
            if (destroyed) return;

            if (stack.length > 1) {
                stack.pop();
                loadEntry(currentEntry());
            } else {
                Lampa.Activity.backward();
            }
        }

        function renderLoading(entry, customText) {
            view.empty();
            appendHero(pageTitle(entry), '', '');

            var loading = node('div', 'lampa-dlna__loading');
            loading.append(node('span', 'lampa-dlna__spinner'));

            var text = customText || tr('lampa_dlna_loading');
            if (entry.type === 'browse' && !isRootEntry(entry)) text = tr('lampa_dlna_loading_folder');
            if (entry.type === 'search' || entry.type === 'all') text = tr('lampa_dlna_searching');

            loading.append(node('span', '', text));
            view.append(loading);

            scroll.reset();
            last = null;

            if (isContentActive()) Lampa.Controller.clear();
        }

        function renderError(entry, message) {
            view.empty();
            appendHero(pageTitle(entry), '', '');

            var list = node('div', 'lampa-dlna__list');
            view.append(createMessage(SVG.warning, tr('lampa_dlna_error_title'), message || '', tr('lampa_dlna_error_hint') + ' Шлюз: ' + gatewayUrl() + '. DLNA: ' + serverUrl() + '.', true));

            list.append(createRow({
                kind: 'action',
                icon: 'retry',
                title: tr('lampa_dlna_retry'),
                meta: tr('lampa_dlna_retry_meta'),
                onEnter: function () {
                    loadEntry(entry);
                }
            }));

            list.append(createRow({
                kind: 'action',
                icon: 'menu',
                title: tr('lampa_dlna_discover_action'),
                meta: tr('lampa_dlna_discover_action_meta'),
                onEnter: function () {
                    runDiscovery(entry, false);
                }
            }));

            if (stack.length > 1) list.append(backRow());
            view.append(list);

            scroll.reset();
            last = null;
            refreshFocus();
        }

        function renderBrowse(entry, response) {
            device = response.device || device;

            var items = response.items || [];
            var folders = [];
            var videos = [];
            var i;

            for (i = 0; i < items.length; i++) {
                if (items[i].isContainer) folders.push(items[i]);
                else if (items[i].kind === 'video') videos.push(items[i]);
            }

            var rootEntry = isRootEntry(entry);
            view.empty();

            var subtitle = '';
            if (rootEntry) {
                subtitle = tr('lampa_dlna_root_sub');
                if (deviceModel()) subtitle += ' · ' + deviceModel();
            } else {
                subtitle = tr('lampa_dlna_counts_folders') + folders.length + ' · ' + tr('lampa_dlna_counts_videos') + videos.length;
            }

            appendHero(rootEntry ? deviceTitle() : (entry.title || tr('lampa_dlna_folder')), subtitle, rootEntry ? '' : pathFor(stack.length - 1));

            var list = node('div', 'lampa-dlna__list');
            var focusTarget = null;

            if (rootEntry) {
                list.append(searchRow());
                list.append(allVideosRow());

                var rootFolders = sortRootFolders(folders);
                for (i = 0; i < rootFolders.length; i++) list.append(folderRow(rootFolders[i]));
                list.append(discoverRow());
            } else {
                if (stack.length > 1) list.append(backRow());

                var sortedFolders = sortByTitle(folders);
                var sortedVideos = sortVideosNewest(videos);

                for (i = 0; i < sortedFolders.length; i++) {
                    var folderNode = folderRow(sortedFolders[i]);
                    if (!focusTarget) focusTarget = folderNode;
                    list.append(folderNode);
                }
                for (i = 0; i < sortedVideos.length; i++) {
                    var folderVideoNode = videoRow(sortedVideos[i], items);
                    if (!focusTarget) focusTarget = folderVideoNode;
                    list.append(folderVideoNode);
                }

                if (!folders.length && !videos.length) {
                    list.append(createMessage(SVG.folder, tr('lampa_dlna_empty_folder'), '', tr('lampa_dlna_empty_folder_hint')));
                }
            }

            view.append(list);
            scroll.reset();
            last = focusTarget;
            refreshFocus();
        }

        function renderAll(entry, response) {
            device = response.device || device;

            var items = sortVideosNewest((response.items || []).filter(function (item) { return item.kind === 'video' && item.url; }));
            view.empty();
            appendHero(pageTitle(entry), tr('lampa_dlna_found') + items.length, pathFor(stack.length - 1));

            var list = node('div', 'lampa-dlna__list');
            if (stack.length > 1) list.append(backRow());

            var firstVideo = null;
            for (var i = 0; i < items.length; i++) {
                var allVideoNode = videoRow(items[i], items);
                if (!firstVideo) firstVideo = allVideoNode;
                list.append(allVideoNode);
            }

            if (!items.length) {
                list.append(createMessage(SVG.film, tr('lampa_dlna_search_empty'), '', tr('lampa_dlna_search_empty_hint')));
            }

            view.append(list);
            scroll.reset();
            last = firstVideo;
            refreshFocus();
        }

        function renderSearch(entry, response) {
            device = response.device || device;

            var items = (response.items || []).filter(function (item) { return item.kind === 'video' && item.url; });
            view.empty();
            appendHero(pageTitle(entry), tr('lampa_dlna_found') + items.length, pathFor(stack.length - 1));

            var list = node('div', 'lampa-dlna__list');
            if (stack.length > 1) list.append(backRow());
            list.append(searchRow(tr('lampa_dlna_search_again'), tr('lampa_dlna_search_again_meta')));

            var firstResult = null;
            for (var i = 0; i < items.length; i++) {
                var resultNode = videoRow(items[i], items);
                if (!firstResult) firstResult = resultNode;
                list.append(resultNode);
            }

            if (!items.length) {
                list.append(createMessage(SVG.search, tr('lampa_dlna_search_empty'), '', tr('lampa_dlna_search_empty_hint')));
            }

            view.append(list);
            scroll.reset();
            last = firstResult;
            refreshFocus();
        }

        function playEntry(entry) {
            var item = entry.item;
            if (!item || !item.url) {
                Lampa.Noty.show(tr('lampa_dlna_no_resource'));
                return;
            }

            var autoTrack = autoSubtitleFor(entry);
            var subtitles = buildSubtitleList(entry, autoTrack);
            var current = { title: prettyTitle(item.title), url: item.url };
            var playlist = entry.playlist && entry.playlist.length ? entry.playlist : [current];
            var timeline = timelineForUrl(item.url);

            if (subtitles.length) current.subtitles = subtitles;
            if (timeline) current.timeline = timeline;

            try {
                if (autoTrack) {
                    activeSubtitleAuto = {
                        url: item.url,
                        index: Number(autoTrack.index),
                        until: Date.now() + 8000
                    };
                } else {
                    activeSubtitleAuto = null;
                }

                Lampa.Player.play(current);
                Lampa.Player.playlist(playlist);

                if (autoTrack) {
                    setTimeout(applyActiveSubtitleAuto, 0);
                    setTimeout(applyActiveSubtitleAuto, 400);
                }
            } catch (error) {
                Lampa.Noty.show(tr('lampa_dlna_play_error') + ': ' + error.message);
            }
        }

        function requestProbe(entry) {
            if (entry.probe || entry._probeRequested) return;
            entry._probeRequested = true;

            entry._probeXhr = apiGet('/api/probe', {
                server: serverUrl(),
                url: entry.item.url
            }, function (response) {
                if (!response || !response.probe) return;

                PROBE_CACHE[entry.item.url] = response.probe;
                entry.probe = response.probe;

                if (!destroyed && currentEntry() === entry) {
                    renderDetail(entry);
                }
            }, function () {
                entry._probeUnavailable = true;
            });
        }

        function renderDetail(entry) {
            var item = entry.item;
            view.empty();

            if (!entry.probe && PROBE_CACHE[item.url]) entry.probe = PROBE_CACHE[item.url];

            var display = prettyTitle(item.title);
            var raw = String(item.title || '');
            var subtitleParts = [];

            if (item.width && item.height) subtitleParts.push(item.width + '×' + item.height);
            else if (item.resolution) subtitleParts.push(item.resolution);
            if (item.durationSeconds) subtitleParts.push(formatDuration(item.durationSeconds));
            if (item.size) subtitleParts.push(formatSize(item.size));

            appendHero(display, subtitleParts.join(' · '), stack.length > 1 ? pathFor(stack.length - 2) : '');

            if (display !== raw && raw) {
                view.append(node('div', 'lampa-dlna__filename', tr('lampa_dlna_filename') + raw));
            }

            var resumeNote = resumeNoteFor(item);
            if (resumeNote) {
                view.append(node('div', 'lampa-dlna__subnote lampa-dlna__subnote--resume', resumeNote));
            }

            view.append(node('div', 'lampa-dlna__section-title', tr('lampa_dlna_tech_section')));

            var chips = node('div', 'lampa-dlna__tech');
            var detailChipList = detailChips(item, entry.probe);

            for (var i = 0; i < detailChipList.length; i++) {
                var chip = node('span', 'lampa-dlna__chip', detailChipList[i].text);
                if (detailChipList[i].accent) chip.addClass('lampa-dlna__chip--accent');
                chips.append(chip);
            }

            view.append(chips);

            var autoSubtitleNote = subtitleAutoNote(entry);
            if (autoSubtitleNote) {
                view.append(node('div', 'lampa-dlna__subnote', autoSubtitleNote));
            }

            var videoStream = getProbeVideo(entry.probe);
            var capability = deviceVideoCapability(videoStream);
            if (capability === 'unsupported') {
                view.append(node(
                    'div',
                    'lampa-dlna__subnote lampa-dlna__subnote--warn',
                    tr('lampa_dlna_device_unsupported_note').replace('{codec}', videoFormatLabel(videoStream))
                ));
            }

            view.append(node('div', 'lampa-dlna__section-title', tr('lampa_dlna_quality_section')));

            var list = node('div', 'lampa-dlna__list');

            list.append(createRow({
                kind: 'play',
                icon: 'play',
                title: capability === 'unsupported' ? tr('lampa_dlna_watch_original') : tr('lampa_dlna_watch_best'),
                meta: directMeta(entry),
                primary: true,
                arrow: false,
                onEnter: function () {
                    playEntry(entry);
                }
            }));

            if (stack.length > 1) list.append(backRow());
            view.append(list);
            view.append(node('div', 'lampa-dlna__note', tr('lampa_dlna_direct_note')));

            scroll.reset();
            last = null;
            refreshFocus();
            requestProbe(entry);
        }

        function loadEntry(entry) {
            loadToken++;
            var token = loadToken;

            if (activeXhr) {
                try { activeXhr.abort(); } catch (error) {}
                activeXhr = null;
            }

            if (entry.type !== 'detail' && !gatewayUrl()) {
                renderError(entry, tr('lampa_dlna_gateway_missing'));
                return;
            }

            if (entry.type === 'detail') {
                renderDetail(entry);
                return;
            }

            if (entry.type === 'browse' && isRootEntry(entry) && !serverUrl() && !entry._autoDiscoveryTried) {
                entry._autoDiscoveryTried = true;
                runDiscovery(entry, true);
                return;
            }

            renderLoading(entry);

            var path = '/api/browse';
            var params = { server: serverUrl() };

            if (entry.type === 'browse') {
                params.id = entry.id;
                params.count = 500;
                params.media = 'video';
            } else if (entry.type === 'all') {
                path = '/api/search_videos';
                params.q = '';
                params.limit = 500;
            } else if (entry.type === 'search') {
                path = '/api/search_videos';
                params.q = entry.remoteQuery || resolveSearchQuery(entry.query);
                params.limit = 500;
            } else {
                return;
            }

            var xhr = apiGet(path, params, function (response) {
                if (destroyed || token !== loadToken) return;
                activeXhr = null;
                device = response.device || device;

                if (entry.type === 'browse') renderBrowse(entry, response);
                else if (entry.type === 'all') renderAll(entry, response);
                else renderSearch(entry, response);
            }, function (message) {
                if (destroyed || token !== loadToken) return;
                activeXhr = null;
                renderError(entry, message);
            });

            activeXhr = xhr;
        }

        this.create = function () {
            root.append(scroll.render());
            scroll.append(view);
            scroll.minus();

            loadEntry(currentEntry());
            this.activity.loader(false);
        };

        this.start = function () {
            if (destroyed) return;

            Lampa.Controller.add('content', {
                toggle: function () {
                    syncCollection();
                },
                left: function () {
                    if (window.Navigator && window.Navigator.canmove('left')) window.Navigator.move('left');
                    else Lampa.Controller.toggle('menu');
                },
                right: function () {
                    if (window.Navigator) window.Navigator.move('right');
                },
                up: function () {
                    if (window.Navigator && window.Navigator.canmove('up')) window.Navigator.move('up');
                    else Lampa.Controller.toggle('head');
                },
                down: function () {
                    if (window.Navigator) window.Navigator.move('down');
                },
                back: function () {
                    goBack();
                }
            });

            Lampa.Controller.toggle('content');
        };

        this.stop = function () {};
        this.pause = function () {};

        this.destroy = function () {
            destroyed = true;
            loadToken++;

            if (activeXhr) {
                try { activeXhr.abort(); } catch (error) {}
                activeXhr = null;
            }

            scroll.destroy();
            root.remove();
            last = null;
        };

        this.render = function () {
            return root;
        };
    }

    function openScreen() {
        Lampa.Activity.push({
            url: '',
            title: tr('lampa_dlna_title'),
            component: SCREEN_ID,
            page: 1
        });
    }

    function addMenuItem() {
        var button = $(
            '<li class="menu__item selector" data-lampa-dlna="menu">' +
                '<div class="menu__ico">' + SVG.menu + '</div>' +
                '<div class="menu__text"></div>' +
            '</li>'
        );

        button.find('.menu__text').text(tr('lampa_dlna_title'));
        button.on('hover:enter', openScreen);

        $('.menu .menu__list').eq(0).append(button);
    }

    function init() {
        registerLang();
        injectStyle();
        registerSettings();
        Lampa.Component.add(SCREEN_ID, DlnaScreen);
        addMenuItem();
        installSubtitleHooks();

        console.log('[Lampa DLNA]', 'плагин инициализирован');
    }

    if (window.appready) init();
    else {
        Lampa.Listener.follow('app', function (event) {
            if (event.type === 'ready') init();
        });
    }
})();
