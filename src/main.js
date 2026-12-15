"use strict";

const {
    app, BrowserWindow, Menu, MenuItem, Tray, nativeImage, nativeTheme, shell, session, ipcMain, dialog,
    globalShortcut, powerMonitor, screen, clipboard, webContents
} = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const log = require('electron-log/main');
const config = require('./config');
const i18n = require('./i18n');
const password = require('./password');
const updates = require('./updates');

const t = i18n.t;
const WA_URL = 'https://web.whatsapp.com';
const UI_DIR = path.join(__dirname, 'ui');
const UI_URL = pathToFileURL(UI_DIR).href;
const ASSETS_DIR = path.join(__dirname, 'assets');

const MSG = ':is(.message-in, .message-out, [data-id])';
const BLUR_MESSAGES_CSS =
    '#main ' + MSG + ':not(' + MSG + ' ' + MSG + ') { filter: blur(7px); transition: filter .12s ease; }' +
    '#main [role="row"]:hover ' + MSG + ':not(' + MSG + ' ' + MSG + '),' +
    '#main ' + MSG + ':not(' + MSG + ' ' + MSG + '):hover { filter: none; }';

const ROW = ':is([role="listitem"], [role="row"])';
const LIST = ':is(#pane-side, [data-testid="archived-drawer"]) ';
const BLUR_LIST_CSS =
    LIST + ROW + ':not(' + ROW + ' ' + ROW + ') { filter: blur(6px); transition: filter .12s ease; }' +
    LIST + ROW + ':not(' + ROW + ' ' + ROW + '):hover { filter: none; }';

const NAMES = '#pane-side span[title], #main header span[title], #main header [data-testid="conversation-info-header-chat-title"]';
const BLUR_NAMES_CSS =
    NAMES + ' { filter: blur(5px); transition: filter .12s ease; }' +
    '#pane-side ' + ROW + ':hover span[title], #main header:hover span[title],' +
    '#main header:hover [data-testid="conversation-info-header-chat-title"] { filter: none; }';

const PHOTO = 'img:not([data-plain-text]):not(.emoji)';
const BLUR_PHOTOS_CSS =
    '#pane-side ' + PHOTO + ', #main header ' + PHOTO + ', img[src*="pps.whatsapp.net"] { filter: blur(6px); transition: filter .12s ease; }' +
    '#pane-side ' + ROW + ':hover ' + PHOTO + ', #main header:hover ' + PHOTO + ', img[src*="pps.whatsapp.net"]:hover { filter: none; }';

const COMPOSER = '#main footer :is([contenteditable="true"], [role="textbox"])';
const BLUR_COMPOSER_CSS =
    COMPOSER + ' { filter: blur(5px); transition: filter .12s ease; }' +
    '#main footer:hover :is([contenteditable="true"], [role="textbox"]),' +
    '#main footer:focus-within :is([contenteditable="true"], [role="textbox"]) { filter: none; }';

const BLUR_AWAY_CSS = 'html[data-prosa-away] #app { filter: blur(16px); transition: filter .15s ease; }';

const PREVIEW = ':is([data-testid="cell-frame-secondary"], [role="gridcell"][aria-colindex="2"] > div:nth-child(2))';
const PREVIEW_ONCE = PREVIEW + ':not(' + PREVIEW + ' ' + PREVIEW + ')';
const BLUR_PREVIEW_CSS =
    LIST + PREVIEW_ONCE + ' { filter: blur(5px); transition: filter .12s ease; }' +
    LIST + ROW + ':hover ' + PREVIEW_ONCE + ' { filter: none; }';

const WALLPAPER = '#main [data-asset-chat-background-dark], #main [data-asset-chat-background-light]';
const WALLPAPER_FALLBACK = '#main [data-testid="conversation-panel-wrapper"] > div:first-child';
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const IMAGE_LIMIT = 4 * 1024 * 1024;

function chatBackgroundCss(dataUrl) {
    var picture = 'background-image: url("' + dataUrl + '") !important; background-size: cover !important;' +
        ' background-position: center !important; background-repeat: no-repeat !important;';
    return WALLPAPER + ' { ' + picture + ' opacity: 1 !important; }' + WALLPAPER_FALLBACK + ' { ' + picture + ' }';
}

function readImage(file) {
    if (!file) {
        return '';
    }
    try {
        var type = IMAGE_TYPES[path.extname(file).toLowerCase()];
        if (!type || fs.statSync(file).size > IMAGE_LIMIT) {
            log.warn('Imagem de fundo ignorada: formato não aceito ou maior que 4 MB');
            return '';
        }
        return 'data:' + type + ';base64,' + fs.readFileSync(file).toString('base64');
    } catch (e) {
        log.warn('Não foi possível ler a imagem de fundo: ' + e);
        return '';
    }
}

function keepListPosition(enabled) {
    if (!window.__prosaKeep) {
        window.__prosaKeep = { on: false };
        var hold = function () {
            var list = document.getElementById('pane-side');
            if (!window.__prosaKeep.on || !list || list.scrollTop === 0) { return; }
            var top = list.scrollTop;
            [60, 200, 500].forEach(function (delay) {
                setTimeout(function () { list.scrollTop = top; }, delay);
            });
        };
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.shiftKey && e.target.closest && e.target.closest('#main footer')) { hold(); }
        }, true);
        document.addEventListener('click', function (e) {
            var send = '#main footer [data-icon="send"], #main footer button[aria-label="Enviar"], #main footer button[aria-label="Send"]';
            if (e.target.closest && e.target.closest(send)) { hold(); }
        }, true);
    }
    window.__prosaKeep.on = enabled;
}

function inspectPage(selectors) {
    var lines = [];
    Object.keys(selectors).forEach(function (name) {
        var found;
        try { found = document.querySelectorAll(selectors[name]).length; } catch (e) { found = 'erro'; }
        lines.push(name + ': ' + found);
    });
    function describe(el, depth, max) {
        var text = el.tagName.toLowerCase();
        ['role', 'data-testid', 'aria-colindex'].forEach(function (name) {
            var value = el.getAttribute(name);
            if (value) { text += '[' + name + '=' + value.replace(/\d{4,}/g, 'N') + ']'; }
        });
        var others = el.getAttributeNames().filter(function (name) {
            return /^(data-|aria-|title$|draggable$|dir$)/.test(name) && name !== 'data-testid' && name !== 'aria-colindex';
        });
        if (others.length) { text += '{' + others.join(',') + '}'; }
        lines.push(new Array(depth + 1).join('  ') + text);
        if (depth < max) {
            Array.prototype.slice.call(el.children, 0, 6).forEach(function (child) { describe(child, depth + 1, max); });
        }
    }
    [['linha da lista', '#pane-side [role="listitem"], #pane-side [role="row"]', 7], ['cabecalho', '#main header', 6],
        ['rodape', '#main footer', 5], ['conversa', '#main', 4]].forEach(function (part) {
        var el = document.querySelector(part[1]);
        lines.push('', '== ' + part[0] + (el ? '' : ': nao encontrado'));
        if (el) { describe(el, 0, part[2]); }
    });
    return lines.join('\n');
}

function diagnosticSelectors() {
    return {
        mensagens: '#main ' + MSG,
        lista: '#pane-side ' + ROW,
        previa: '#pane-side ' + PREVIEW,
        nomes: NAMES,
        fotos: '#pane-side ' + PHOTO + ', #main header ' + PHOTO,
        digitacao: COMPOSER,
        fundo: WALLPAPER,
        fundoReserva: WALLPAPER_FALLBACK,
        botao: '#prosa-bonus-button'
    };
}

const BONUS_BUTTON_CSS =
    '#prosa-bonus-button { position: fixed; left: 14px; bottom: 112px; z-index: 50; display: flex; align-items: center;' +
    ' justify-content: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 50%; cursor: pointer;' +
    ' background: linear-gradient(135deg, #0a6f57, #2fc29b); box-shadow: 0 1px 5px rgba(0, 0, 0, .35);' +
    ' transition: transform .12s ease, box-shadow .12s ease; }' +
    '#prosa-bonus-button:hover { transform: scale(1.1); box-shadow: 0 2px 8px rgba(0, 0, 0, .45); }' +
    '#prosa-bonus-button:focus-visible { outline: 2px solid #ffffff; outline-offset: 2px; }' +
    '#prosa-bonus-button svg { width: 20px; height: 20px; fill: none; stroke: #ffffff; stroke-width: 1.8;' +
    ' stroke-linecap: round; stroke-linejoin: round; }' +
    '@media (max-width: 700px) { #prosa-bonus-button { display: none; } }';

function injectBonusButton(title) {
    var SVG = 'http://www.w3.org/2000/svg';
    window.__prosaBonusTitle = title;
    function build() {
        var btn = document.getElementById('prosa-bonus-button');
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'prosa-bonus-button';
            btn.type = 'button';
            var svg = document.createElementNS(SVG, 'svg');
            svg.setAttribute('viewBox', '0 0 24 24');
            ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 'M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z']
                .forEach(function (d) {
                    var path = document.createElementNS(SVG, 'path');
                    path.setAttribute('d', d);
                    svg.appendChild(path);
                });
            btn.appendChild(svg);
            btn.addEventListener('click', function () {
                if (window.prosaBridge) { window.prosaBridge.openBonus(); }
            });
            document.body.appendChild(btn);
        }
        btn.title = window.__prosaBonusTitle;
        btn.setAttribute('aria-label', window.__prosaBonusTitle);
    }
    build();
    if (!window.__prosaBonusObserver) {
        window.__prosaBonusObserver = new MutationObserver(function () {
            if (!document.getElementById('prosa-bonus-button')) { build(); }
        });
        window.__prosaBonusObserver.observe(document.body, { childList: true });
    }
}

function removeBonusButton() {
    var btn = document.getElementById('prosa-bonus-button');
    if (btn) { btn.remove(); }
    if (window.__prosaBonusObserver) {
        window.__prosaBonusObserver.disconnect();
        window.__prosaBonusObserver = null;
    }
}

const ZOOM = { small: 0.9, normal: 1, medium: 1.1, large: 1.25 };
const SOURCE_URL = 'https://github.com/Derciel/prosa';

let mainWindow = null;
let lockWindow = null;
let settingsWindow = null;
let tray = null;
let pendingRestartPrompt = '';
let muteTimer = null;
let locked = false;
let quitting = false;
let hasUnread = false;
let pageStyleKeys = [];
let pendingGroupLink = null;
let userAgent = '';
const throttle = password.createThrottle();

const GROUP_LINK_RE = /https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]+/;

function extractGroupLink(args) {
    for (var i = 0; i < args.length; i++) {
        var match = GROUP_LINK_RE.exec(args[i]);
        if (match) {
            return match[0];
        }
    }
    return null;
}

function alive(win) {
    return win && !win.isDestroyed();
}

function isMuted() {
    return config.get('quietMode') === true || config.get('muteUntil') > Date.now();
}

function currentMuteMode() {
    if (config.get('quietMode') === true) {
        return 'always';
    }
    return config.get('muteUntil') > Date.now() ? config.get('muteMode') : 'off';
}

function tomorrowMorning() {
    var morning = new Date();
    morning.setDate(morning.getDate() + 1);
    morning.setHours(8, 0, 0, 0);
    return morning.getTime();
}

function setMute(mode) {
    var hour = 60 * 60 * 1000;
    var until = { '1h': Date.now() + hour, '8h': Date.now() + 8 * hour, tomorrow: tomorrowMorning() }[mode] || 0;
    config.set('quietMode', mode === 'always');
    config.set('muteMode', mode);
    config.set('muteUntil', until);
    config.write();
    applyMute();
}

function applyMute() {
    clearTimeout(muteTimer);
    var left = config.get('muteUntil') - Date.now();
    if (left > 0) {
        muteTimer = setTimeout(applyMute, Math.min(left + 500, 2147483000));
    }
    if (alive(mainWindow)) {
        mainWindow.webContents.setAudioMuted(isMuted() && config.get('muteSounds') === true);
    }
    if (tray) {
        tray.setToolTip(isMuted() ? t('mute.tooltip') : 'Prosa');
    }
    buildMenu();
    updateTrayMenu();
}

function muteItems(withShortcut) {
    var mode = currentMuteMode();
    var choices = [['off', 'mute.off'], ['1h', 'mute.1h'], ['8h', 'mute.8h'], ['tomorrow', 'mute.tomorrow'], ['always', 'mute.always']];
    return choices.map(function (choice) {
        var item = {
            label: t(choice[1]),
            type: 'radio',
            checked: mode === choice[0],
            click: function () { setMute(choice[0] === 'always' && mode === 'always' ? 'off' : choice[0]); }
        };
        if (withShortcut && choice[0] === 'always') {
            item.accelerator = 'CmdOrCtrl+Alt+Q';
        }
        return item;
    });
}

function isWhatsAppHost(url) {
    try {
        var host = new URL(url).hostname;
        return host === 'whatsapp.com' || host.endsWith('.whatsapp.com') || host.endsWith('.whatsapp.net');
    } catch (e) {
        return false;
    }
}

function openExternalSafe(url) {
    try {
        var protocol = new URL(url).protocol;
        if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') {
            shell.openExternal(url);
            return;
        }
    } catch (e) {}
    log.warn('URL externa bloqueada: ' + url);
}

function fromOurUi(event) {
    var url = event.senderFrame ? event.senderFrame.url : '';
    return url.startsWith(UI_URL);
}

function applyLanguage() {
    i18n.setLanguage(i18n.resolveLanguage(config.get('language'), app.getLocale()));
}

function buildUserAgent() {
    var tokens = new RegExp('\\s(?:Electron|' + app.getName().replace(/[^\w]/g, '') + ')\\/\\S+', 'gi');
    return session.defaultSession.getUserAgent().replace(tokens, '');
}

function isPositionVisible(x, y, width) {
    if (typeof x !== 'number' || typeof y !== 'number') {
        return false;
    }
    return screen.getAllDisplays().some(function (display) {
        var area = display.workArea;
        return x < area.x + area.width && x + (width || 100) > area.x &&
            y < area.y + area.height && y + 50 > area.y;
    });
}

function showMain() {
    if (!alive(mainWindow)) {
        return;
    }
    if (mainWindow.isMinimized()) {
        mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
    syncLockWindow();
}

function toggleMain() {
    if (alive(mainWindow) && mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
    } else {
        showMain();
    }
}

async function applyPageStyles(reset) {
    if (!alive(mainWindow)) {
        return;
    }
    var wc = mainWindow.webContents;
    if (!reset) {
        for (var i = 0; i < pageStyleKeys.length; i++) {
            try { await wc.removeInsertedCSS(pageStyleKeys[i]); } catch (e) {}
        }
    }
    pageStyleKeys = [];
    try {
        var wanted = [
            ['blurMessages', BLUR_MESSAGES_CSS],
            ['blurList', BLUR_LIST_CSS],
            ['blurPreview', BLUR_PREVIEW_CSS],
            ['blurNames', BLUR_NAMES_CSS],
            ['blurPhotos', BLUR_PHOTOS_CSS],
            ['blurComposer', BLUR_COMPOSER_CSS],
            ['blurOnBlur', BLUR_AWAY_CSS],
            ['bonusButton', BONUS_BUTTON_CSS]
        ];
        for (var j = 0; j < wanted.length; j++) {
            if (config.get(wanted[j][0])) {
                pageStyleKeys.push(await wc.insertCSS(wanted[j][1]));
            }
        }
        var background = readImage(config.get('chatBackground'));
        if (background) {
            pageStyleKeys.push(await wc.insertCSS(chatBackgroundCss(background)));
        }
        await wc.executeJavaScript('(' + keepListPosition.toString() + ')(' + (config.get('keepListPosition') === true) + ')');
        await applyBonusButton();
        await syncAway();
    } catch (e) {
        log.warn('Não foi possível aplicar os estilos da página: ' + e);
    }
}

function applyBonusButton() {
    if (!alive(mainWindow)) {
        return Promise.resolve();
    }
    var source = config.get('bonusButton')
        ? '(' + injectBonusButton.toString() + ')(' + JSON.stringify(t('btn.bonus')) + ')'
        : '(' + removeBonusButton.toString() + ')()';
    return mainWindow.webContents.executeJavaScript(source).catch(function (e) {
        log.warn('Botão lateral: ' + e);
    });
}

function syncAway() {
    if (!alive(mainWindow)) {
        return Promise.resolve();
    }
    var away = config.get('blurOnBlur') === true && !mainWindow.isFocused();
    return mainWindow.webContents.executeJavaScript(
        'document.documentElement.toggleAttribute("data-prosa-away", ' + away + ')'
    ).catch(function () {});
}

async function onDomReady() {
    var wc = mainWindow.webContents;
    wc.setZoomFactor(ZOOM[config.get('fontSize')] || 1);
    await applyPageStyles(true);
    var cssFile = config.get('customCss');
    if (cssFile) {
        try {
            var stat = fs.statSync(cssFile);
            if (stat.size <= 512 * 1024) {
                await wc.insertCSS(fs.readFileSync(cssFile, 'utf-8'));
                log.info('CSS personalizado carregado: ' + cssFile);
            }
        } catch (e) {
            log.error('Erro no CSS personalizado: ' + e);
        }
    }
}

function updateBadge(title) {
    var match = title.match(/\((\d+)\)/);
    var count = match ? parseInt(match[1], 10) : 0;
    if (count > 0) {
        if (!mainWindow.isFocused() && !isMuted() && !locked) {
            mainWindow.flashFrame(true);
        }
        var name = count > 9 ? 0 : count;
        mainWindow.setOverlayIcon(
            nativeImage.createFromPath(path.join(ASSETS_DIR, 'badges', 'badge-' + name + '.png')), 'mensagens novas');
    } else {
        mainWindow.setOverlayIcon(null, '');
    }
    var unread = count > 0;
    if (unread !== hasUnread) {
        hasUnread = unread;
        updateTrayIcon();
    }
}

function createMainWindow() {
    var posX = config.get('posX');
    var posY = config.get('posY');
    if (!isPositionVisible(posX, posY, config.get('width'))) {
        posX = undefined;
        posY = undefined;
    }

    mainWindow = new BrowserWindow({
        x: posX,
        y: posY,
        width: config.get('width'),
        height: config.get('height'),
        minWidth: 600,
        minHeight: 500,
        title: 'Prosa',
        show: false,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#111b21' : '#ffffff',
        autoHideMenuBar: config.get('autoHideMenuBar'),
        icon: path.join(ASSETS_DIR, 'icon.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload-main.js'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            spellcheck: true
        }
    });
    config.setWindowProvider(function () { return mainWindow; });

    var wc = mainWindow.webContents;
    wc.on('context-menu', onContextMenu);
    wc.on('dom-ready', onDomReady);
    wc.on('did-finish-load', function () {
        if (pendingGroupLink) {
            openGroupLink(pendingGroupLink);
            pendingGroupLink = null;
        }
    });
    wc.on('did-fail-load', function (event, code, description, url, isMainFrame) {
        if (isMainFrame && code !== -3) {
            log.warn('Falha ao carregar o WhatsApp Web (' + description + '), tentando de novo em 5 s');
            setTimeout(function () {
                if (alive(mainWindow)) {
                    mainWindow.webContents.loadURL(WA_URL, { userAgent: userAgent });
                }
            }, 5000);
        }
    });
    wc.on('render-process-gone', function (event, details) {
        log.error('Processo da página encerrou: ' + details.reason);
        if (details.reason !== 'clean-exit' && alive(mainWindow)) {
            mainWindow.webContents.reload();
        }
    });

    mainWindow.on('page-title-updated', function (event, title) { updateBadge(title); });

    var showInitial = function () {
        if (!alive(mainWindow) || mainWindow.isVisible()) {
            return;
        }
        if (config.get('startMinimized') && tray) {
            return;
        }
        if (config.get('maximized')) {
            mainWindow.maximize();
        }
        showMain();
    };
    mainWindow.once('ready-to-show', showInitial);
    setTimeout(showInitial, 5000);

    var saveBounds = function () {
        if (mainWindow.isMinimized() || mainWindow.isFullScreen()) {
            return;
        }
        var bounds = mainWindow.getNormalBounds();
        config.set('posX', bounds.x);
        config.set('posY', bounds.y);
        config.set('width', bounds.width);
        config.set('height', bounds.height);
        config.saveSoon();
    };
    mainWindow.on('move', saveBounds);
    mainWindow.on('resize', saveBounds);

    mainWindow.on('close', function (event) {
        if (!quitting && tray) {
            event.preventDefault();
            mainWindow.hide();
        } else if (!quitting) {
            app.quit();
        }
    });
    mainWindow.on('show', function () { syncLockWindow(); updateTrayMenu(); });
    mainWindow.on('restore', syncLockWindow);
    mainWindow.on('hide', function () {
        syncLockWindow();
        updateTrayMenu();
        if (config.get('lockOnHide')) { lockApp(); }
    });
    mainWindow.on('minimize', function () {
        syncLockWindow();
        if (config.get('lockOnHide')) { lockApp(); }
    });
    mainWindow.on('focus', syncAway);
    mainWindow.on('blur', syncAway);
    mainWindow.on('closed', function () { mainWindow = null; });

    wc.setUserAgent(userAgent);
    mainWindow.loadURL(WA_URL, { userAgent: userAgent });
}

function openGroupLink(link) {
    if (!link || !alive(mainWindow)) {
        return;
    }
    log.info('Abrindo link de grupo');
    mainWindow.webContents.executeJavaScript(
        '(function (link) {' +
            'var el = document.createElement("a");' +
            'el.href = link; el.rel = "noopener noreferrer"; el.style.display = "none";' +
            'document.body.appendChild(el);' +
            'setTimeout(function () { el.click(); el.remove(); }, 500);' +
        '})(' + JSON.stringify(link) + ')'
    ).catch(function (e) { log.warn('Não foi possível abrir o link de grupo: ' + e); });
}

function onContextMenu(event, params) {
    var menu = new Menu();
    var wc = mainWindow.webContents;

    if (params.misspelledWord) {
        if (params.dictionarySuggestions.length > 0) {
            params.dictionarySuggestions.forEach(function (suggestion) {
                menu.append(new MenuItem({ label: suggestion, click: function () { wc.replaceMisspelling(suggestion); } }));
            });
        } else {
            menu.append(new MenuItem({ label: t('ctx.noSuggestions'), enabled: false }));
        }
        menu.append(new MenuItem({ type: 'separator' }));
        menu.append(new MenuItem({
            label: t('ctx.addToDictionary'),
            click: function () { wc.session.addWordToSpellCheckerDictionary(params.misspelledWord); }
        }));
        menu.append(new MenuItem({ type: 'separator' }));
    }
    if (params.isEditable) {
        menu.append(new MenuItem({ label: t('menu.cut'), role: 'cut', enabled: params.editFlags.canCut }));
        menu.append(new MenuItem({ label: t('menu.copy'), role: 'copy', enabled: params.editFlags.canCopy }));
        menu.append(new MenuItem({ label: t('menu.paste'), role: 'paste', enabled: params.editFlags.canPaste }));
        menu.append(new MenuItem({ label: t('menu.selectAll'), role: 'selectAll', enabled: params.editFlags.canSelectAll }));
    } else if (params.selectionText) {
        menu.append(new MenuItem({ label: t('menu.copy'), role: 'copy' }));
    }
    if (params.linkURL) {
        if (menu.items.length > 0) {
            menu.append(new MenuItem({ type: 'separator' }));
        }
        menu.append(new MenuItem({ label: t('ctx.copyLink'), click: function () { clipboard.writeText(params.linkURL); } }));
    }
    if (menu.items.length > 0) {
        menu.popup({ window: mainWindow });
    }
}

function setupSession() {
    var ses = session.defaultSession;
    userAgent = buildUserAgent();
    ses.setUserAgent(userAgent);
    log.info('User agent: ' + userAgent);

    var allowed = function (permission, origin) {
        if (!isWhatsAppHost(origin)) {
            return false;
        }
        if (permission === 'notifications' && (isMuted() || locked)) {
            return false;
        }
        return true;
    };
    ses.setPermissionRequestHandler(function (contents, permission, callback, details) {
        callback(allowed(permission, details.requestingUrl || contents.getURL()));
    });
    ses.setPermissionCheckHandler(function (contents, permission, requestingOrigin) {
        return allowed(permission, requestingOrigin);
    });

    try {
        var languages = ses.availableSpellCheckerLanguages.filter(function (l) { return l === 'pt-BR' || l === 'en-US'; });
        if (languages.length > 0) {
            ses.setSpellCheckerLanguages(languages);
        }
    } catch (e) {
        log.warn('Corretor ortográfico indisponível: ' + e);
    }
}

function applyProxy() {
    var ses = session.defaultSession;
    var host = config.get('httpProxy');
    if (config.get('useProxy') && host) {
        var secure = config.get('httpsProxy') || host;
        log.info('Proxy configurado: http=' + host + ';https=' + secure);
        return ses.setProxy({ proxyRules: 'http=' + host + ';https=' + secure }).catch(function (e) {
            log.error('Não foi possível configurar o proxy: ' + e);
        });
    }
    return ses.setProxy({ mode: 'system' }).catch(function () {});
}

function trayImage() {
    return nativeImage.createFromPath(path.join(ASSETS_DIR, hasUnread ? 'tray-unread.png' : 'tray.png'));
}

function updateTrayIcon() {
    if (tray) {
        tray.setImage(trayImage());
    }
}

function updateTrayMenu() {
    if (!tray) {
        return;
    }
    var visible = alive(mainWindow) && mainWindow.isVisible();
    tray.setContextMenu(Menu.buildFromTemplate([
        {
            label: visible ? t('tray.hide') : t('tray.show'),
            click: function () { if (visible) { mainWindow.hide(); } else { showMain(); } }
        },
        { label: t('tray.lock'), click: lockOrConfigure },
        { label: t('mute.title'), submenu: muteItems(false) },
        { type: 'separator' },
        { label: t('tray.quit'), click: function () { app.quit(); } }
    ]));
}

function createTray() {
    if (tray) {
        return;
    }
    try {
        tray = new Tray(trayImage());
    } catch (e) {
        log.error('Não foi possível criar o ícone da bandeja: ' + e);
        tray = null;
        return;
    }
    tray.setToolTip(isMuted() ? t('mute.tooltip') : 'Prosa');
    tray.on('click', showMain);
    updateTrayMenu();
}

function destroyTray() {
    if (tray) {
        tray.destroy();
        tray = null;
    }
}

function lockConfigured() {
    return config.get('lockEnabled') === true && !!config.get('lockHash');
}

function fitLockWindow() {
    if (alive(lockWindow) && alive(mainWindow)) {
        lockWindow.setBounds(mainWindow.getBounds());
    }
}

function syncLockWindow() {
    if (!locked || !alive(lockWindow) || !alive(mainWindow)) {
        return;
    }
    if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
        fitLockWindow();
        if (!lockWindow.isVisible()) {
            lockWindow.show();
        }
        lockWindow.focus();
    } else {
        lockWindow.hide();
    }
}

function lockApp() {
    if (locked || !lockConfigured() || !alive(mainWindow)) {
        return false;
    }
    locked = true;
    throttle.reset();
    if (alive(settingsWindow)) { settingsWindow.destroy(); }

    mainWindow.setContentProtection(true);

    lockWindow = new BrowserWindow({
        parent: mainWindow,
        modal: true,
        frame: false,
        show: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#111b21' : '#f3f6f5',
        webPreferences: {
            preload: path.join(UI_DIR, 'preload-ui.js'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false
        }
    });
    lockWindow.setMenu(null);
    lockWindow.on('close', function (event) {
        if (locked && !quitting) {
            event.preventDefault();
        }
    });
    lockWindow.on('blur', function () {
        if (locked && alive(lockWindow) && alive(mainWindow) && mainWindow.isVisible() && !mainWindow.isMinimized()) {
            lockWindow.focus();
        }
    });
    lockWindow.loadFile(path.join(UI_DIR, 'lock.html'));
    fitLockWindow();
    lockWindow.once('ready-to-show', syncLockWindow);
    updateTrayMenu();
    log.info('Prosa bloqueado');
    return true;
}

function unlockApp() {
    locked = false;
    throttle.reset();
    if (alive(lockWindow)) {
        lockWindow.destroy();
    }
    lockWindow = null;
    if (alive(mainWindow)) {
        mainWindow.setContentProtection(false);
        mainWindow.focus();
    }
    log.info('Prosa desbloqueado');
    if (pendingRestartPrompt) {
        var version = pendingRestartPrompt;
        pendingRestartPrompt = '';
        promptRestart(version);
    }
}

function lockOrConfigure() {
    if (!lockApp() && !locked) {
        showMain();
        openSettings();
    }
}

ipcMain.handle('lock:unlock', function (event, attempt) {
    if (!fromOurUi(event) || !locked) {
        return { ok: false, error: 'err.generic' };
    }
    var wait = throttle.waitSeconds();
    if (wait > 0) {
        return { ok: false, error: 'err.wait', vars: { s: wait } };
    }
    if (password.verify(attempt, config.get('lockHash'), config.get('lockSalt'))) {
        unlockApp();
        return { ok: true };
    }
    throttle.fail();
    var after = throttle.waitSeconds();
    return after > 0 ? { ok: false, error: 'err.wait', vars: { s: after } } : { ok: false, error: 'err.pwWrong' };
});

ipcMain.handle('lock:forgot', async function (event) {
    if (!fromOurUi(event) || !locked) {
        return { ok: false };
    }
    log.warn('Senha esquecida: apagando os dados locais');
    try {
        await session.defaultSession.clearStorageData();
        await session.defaultSession.clearCache();
    } catch (e) {
        log.error('Erro ao limpar os dados: ' + e);
    }
    config.set('lockEnabled', false);
    config.set('lockHash', '');
    config.set('lockSalt', '');
    config.write();
    quitting = true;
    app.relaunch();
    app.exit(0);
    return { ok: true };
});

function startIdleWatcher() {
    setInterval(function () {
        var minutes = config.get('lockAfterMinutes');
        if (!locked && minutes > 0 && lockConfigured() && powerMonitor.getSystemIdleTime() >= minutes * 60) {
            lockApp();
        }
    }, 15000);
    powerMonitor.on('lock-screen', function () {
        if (lockConfigured()) {
            lockApp();
        }
    });
}

function openUiWindow(file, options, hash) {
    var win = new BrowserWindow(Object.assign({
        show: false,
        center: true,
        minimizable: false,
        maximizable: false,
        autoHideMenuBar: true,
        title: 'Prosa',
        icon: path.join(ASSETS_DIR, 'icon.png'),
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#111b21' : '#f3f6f5',
        webPreferences: {
            preload: path.join(UI_DIR, 'preload-ui.js'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false
        }
    }, options));
    win.setMenu(null);
    win.loadFile(path.join(UI_DIR, file), hash ? { hash: hash } : undefined);
    win.once('ready-to-show', function () { win.show(); });
    return win;
}

var SETTINGS_TABS = ['general', 'appearance', 'privacy', 'bonus', 'advanced', 'about'];

function openSettings(tab) {
    if (locked) {
        return;
    }
    var target = SETTINGS_TABS.indexOf(tab) >= 0 ? tab : 'general';
    if (alive(settingsWindow)) {
        if (settingsWindow.isMinimized()) {
            settingsWindow.restore();
        }
        settingsWindow.show();
        settingsWindow.focus();
        settingsWindow.webContents.send('ui:goto', target);
        return;
    }
    settingsWindow = openUiWindow('settings.html', {
        width: 880,
        height: 660,
        minWidth: 640,
        minHeight: 480,
        resizable: true
    }, target);
    settingsWindow.on('closed', function () { settingsWindow = null; });
}

var BOOLEAN_KEYS = ['blurMessages', 'blurList', 'blurPreview', 'keepListPosition', 'blurNames', 'blurPhotos', 'blurComposer', 'blurOnBlur', 'bonusButton',
    'quietMode', 'muteSounds', 'lockEnabled', 'lockOnHide', 'trayIcon', 'startMinimized', 'autostart', 'autoHideMenuBar',
    'disableGpu', 'globalShortcut', 'useProxy'];
var PROXY_RE = /^[A-Za-z0-9._\-:\[\]@]{0,200}$/;

ipcMain.on('ui:strings', function (event) {
    event.returnValue = fromOurUi(event) ? i18n.allStrings() : {};
});

ipcMain.handle('ui:info', function (event) {
    return fromOurUi(event) ? { version: app.getVersion() } : {};
});

ipcMain.on('ui:open-source', function (event) {
    if (fromOurUi(event)) {
        shell.openExternal(SOURCE_URL);
    }
});

ipcMain.on('bonus:open', function (event) {
    var fromMain = alive(mainWindow) && event.sender === mainWindow.webContents;
    var url = event.senderFrame ? event.senderFrame.url : '';
    if (fromMain && isWhatsAppHost(url)) {
        openSettings('bonus');
    }
});

ipcMain.handle('update:get', function (event) {
    return fromOurUi(event) ? updates.getState() : {};
});
ipcMain.on('update:check', function (event) {
    if (fromOurUi(event) && !locked) {
        updates.check();
    }
});
ipcMain.on('update:install', function (event) {
    if (fromOurUi(event) && !locked && updates.getState().status === 'downloaded') {
        quitting = true;
        updates.install();
    }
});
updates.onChange(function (state) {
    if (alive(settingsWindow)) {
        settingsWindow.webContents.send('update:state', state);
    }
});

ipcMain.on('ui:close', function (event) {
    if (!fromOurUi(event)) {
        return;
    }
    var win = BrowserWindow.fromWebContents(event.sender);
    if (alive(win) && win !== lockWindow) {
        win.close();
    }
});

ipcMain.handle('settings:get', function (event) {
    if (!fromOurUi(event) || locked) {
        return {};
    }
    var current = config.all();
    current.hasPassword = !!current.lockHash;
    delete current.lockHash;
    delete current.lockSalt;
    return current;
});

ipcMain.handle('settings:pick-css', async function (event) {
    if (!fromOurUi(event) || locked) {
        return null;
    }
    var result = await dialog.showOpenDialog(settingsWindow, {
        properties: ['openFile'],
        filters: [{ name: 'CSS', extensions: ['css'] }]
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
});

ipcMain.handle('settings:pick-image', async function (event) {
    if (!fromOurUi(event) || locked) {
        return null;
    }
    var result = await dialog.showOpenDialog(settingsWindow, {
        properties: ['openFile'],
        filters: [{ name: 'Imagem', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
    });
    if (result.canceled || result.filePaths.length === 0) {
        return null;
    }
    return readImage(result.filePaths[0]) ? { path: result.filePaths[0] } : { error: true };
});

ipcMain.handle('settings:diagnostic', async function (event) {
    if (!fromOurUi(event) || locked || !alive(mainWindow)) {
        return false;
    }
    try {
        var report = await mainWindow.webContents.executeJavaScript(
            '(' + inspectPage.toString() + ')(' + JSON.stringify(diagnosticSelectors()) + ')');
        clipboard.writeText('Prosa ' + app.getVersion() + ' - diagnostico (sem nomes, textos ou numeros)\n\n' + report);
        return true;
    } catch (e) {
        log.warn('Diagnóstico falhou: ' + e);
        return false;
    }
});

ipcMain.handle('settings:save', function (event, payload) {
    if (!fromOurUi(event) || locked || !payload || typeof payload.values !== 'object') {
        return { ok: false, error: 'err.generic' };
    }
    var v = payload.values;
    var lock = payload.lock || {};

    var clean = {};
    for (var i = 0; i < BOOLEAN_KEYS.length; i++) {
        clean[BOOLEAN_KEYS[i]] = v[BOOLEAN_KEYS[i]] === true;
    }
    clean.fontSize = ZOOM[v.fontSize] ? v.fontSize : 'normal';
    clean.language = (v.language === 'pt-BR' || v.language === 'en') ? v.language : 'auto';
    clean.lockAfterMinutes = [0, 1, 5, 15, 30, 60].indexOf(v.lockAfterMinutes) >= 0 ? v.lockAfterMinutes : 0;
    clean.customCss = (typeof v.customCss === 'string' && v.customCss.length < 600) ? v.customCss : '';
    clean.chatBackground = (typeof v.chatBackground === 'string' && v.chatBackground.length < 600 &&
        IMAGE_TYPES[path.extname(v.chatBackground).toLowerCase()]) ? v.chatBackground : '';
    if (typeof v.httpProxy !== 'string' || typeof v.httpsProxy !== 'string' ||
        !PROXY_RE.test(v.httpProxy) || !PROXY_RE.test(v.httpsProxy)) {
        return { ok: false, error: 'err.generic' };
    }
    clean.httpProxy = v.httpProxy;
    clean.httpsProxy = v.httpsProxy;

    var hadPassword = !!config.get('lockHash');
    var newHash = null;
    var wait = throttle.waitSeconds();
    var checkCurrent = function () {
        if (wait > 0) {
            return { ok: false, error: 'err.wait', vars: { s: wait } };
        }
        if (!lock.current) {
            return { ok: false, error: 'err.pwCurrentRequired' };
        }
        if (!password.verify(lock.current, config.get('lockHash'), config.get('lockSalt'))) {
            throttle.fail();
            return { ok: false, error: 'err.pwWrong' };
        }
        throttle.reset();
        return null;
    };

    var failure = null;
    if (clean.lockEnabled) {
        if (lock.newPassword) {
            if (String(lock.newPassword).length < 4) {
                return { ok: false, error: 'err.pwShort' };
            }
            if (lock.newPassword !== lock.newPassword2) {
                return { ok: false, error: 'err.pwMismatch' };
            }
            if (hadPassword) {
                failure = checkCurrent();
            }
            if (failure) { return failure; }
            newHash = password.hash(lock.newPassword);
        } else if (!hadPassword) {
            return { ok: false, error: 'err.pwNewRequired' };
        }
    } else if (hadPassword) {
        failure = checkCurrent();
        if (failure) { return failure; }
    }

    var reloadNeeded = clean.customCss !== config.get('customCss');
    Object.keys(clean).forEach(function (key) { config.set(key, clean[key]); });
    if (clean.quietMode) {
        config.set('muteMode', 'always');
        config.set('muteUntil', 0);
    } else if (config.get('muteMode') === 'always') {
        config.set('muteMode', 'off');
    }
    if (newHash) {
        config.set('lockHash', newHash.hash);
        config.set('lockSalt', newHash.salt);
    }
    if (!clean.lockEnabled) {
        config.set('lockHash', '');
        config.set('lockSalt', '');
    }
    config.write();
    applySettings(reloadNeeded);
    return { ok: true };
});

function applySettings(reloadNeeded) {
    applyLanguage();
    buildMenu();
    if (config.get('trayIcon')) { createTray(); } else { destroyTray(); }
    updateTrayMenu();
    if (alive(mainWindow)) {
        mainWindow.setAutoHideMenuBar(config.get('autoHideMenuBar'));
        mainWindow.setMenuBarVisibility(!config.get('autoHideMenuBar'));
        mainWindow.webContents.setZoomFactor(ZOOM[config.get('fontSize')] || 1);
        if (reloadNeeded) {
            mainWindow.webContents.reload();
        } else {
            applyPageStyles(false);
        }
    }
    applyProxy();
    applyAutostart();
    registerGlobalShortcut();
    applyMute();
}

function applyAutostart() {
    if (app.isPackaged) {
        app.setLoginItemSettings({ openAtLogin: config.get('autostart') === true });
    }
}

function registerGlobalShortcut() {
    globalShortcut.unregisterAll();
    if (config.get('globalShortcut')) {
        var ok = globalShortcut.register('CommandOrControl+Alt+W', toggleMain);
        if (!ok) {
            log.warn('Não foi possível registrar o atalho global');
        }
    }
}

function changeAudioRate(delta) {
    if (!alive(mainWindow) || locked) {
        return;
    }
    mainWindow.webContents.executeJavaScript(
        '(function () {' +
            'var rate = Math.round(((window.audioRate || 1) + (' + delta + ')) * 10) / 10;' +
            'window.audioRate = Math.min(4, Math.max(0.4, rate));' +
            'if (!window.__audioRateHook) {' +
                'window.__audioRateHook = true;' +
                'document.addEventListener("play", function (e) {' +
                    'if (e.target && e.target.tagName == "AUDIO") { e.target.playbackRate = window.audioRate || 1; }' +
                '}, true);' +
            '}' +
            'Array.prototype.forEach.call(document.querySelectorAll("audio"), function (a) { a.playbackRate = window.audioRate; });' +
        '})()'
    ).catch(function () {});
}

function buildMenu() {
    var template = [
        {
            label: t('menu.file'),
            submenu: [
                { label: t('menu.settings'), accelerator: 'CmdOrCtrl+,', click: function () { openSettings('general'); } },
                { label: t('menu.bonus'), accelerator: 'CmdOrCtrl+Shift+B', click: function () { openSettings('bonus'); } },
                {
                    label: t('menu.checkUpdates'),
                    click: function () {
                        if (locked) { return; }
                        openSettings('about');
                        updates.check();
                    }
                },
                { label: t('menu.about'), click: function () { openSettings('about'); } },
                { type: 'separator' },
                { label: t('menu.quit'), accelerator: 'CmdOrCtrl+Q', click: function () { app.quit(); } }
            ]
        },
        {
            label: t('menu.edit'),
            submenu: [
                { label: t('menu.undo'), role: 'undo' },
                { label: t('menu.redo'), role: 'redo' },
                { type: 'separator' },
                { label: t('menu.cut'), role: 'cut' },
                { label: t('menu.copy'), role: 'copy' },
                { label: t('menu.paste'), role: 'paste' },
                { label: t('menu.selectAll'), role: 'selectAll' }
            ]
        },
        {
            label: t('menu.view'),
            submenu: [
                {
                    label: t('menu.reload'),
                    accelerator: 'CmdOrCtrl+R',
                    click: function () { if (alive(mainWindow) && !locked) { mainWindow.webContents.reload(); } }
                },
                { label: t('menu.fullscreen'), role: 'togglefullscreen' },
                { type: 'separator' },
                {
                    label: t('menu.blur'),
                    type: 'checkbox',
                    accelerator: 'CmdOrCtrl+Alt+B',
                    checked: config.get('blurMessages') === true,
                    click: function (item) {
                        config.set('blurMessages', item.checked);
                        config.write();
                        applyPageStyles(false);
                    }
                },
                { label: t('mute.title'), submenu: muteItems(true) },
                { type: 'separator' },
                { label: t('menu.lockNow'), accelerator: 'CmdOrCtrl+L', click: lockOrConfigure },
                { type: 'separator' },
                { label: t('menu.devtools'), accelerator: 'CmdOrCtrl+Shift+I', role: 'toggleDevTools' }
            ]
        },
        {
            label: t('menu.window'),
            submenu: [
                { label: t('menu.minimize'), role: 'minimize' },
                { label: t('menu.close'), role: 'close' }
            ]
        },
        {
            label: t('menu.audio'),
            submenu: [
                { label: t('menu.audioUp'), accelerator: 'CmdOrCtrl+=', click: function () { changeAudioRate(0.2); } },
                { label: t('menu.audioDown'), accelerator: 'CmdOrCtrl+-', click: function () { changeAudioRate(-0.2); } }
            ]
        }
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function promptRestart(version) {
    if (locked) {
        pendingRestartPrompt = version;
        return;
    }
    var options = {
        type: 'info',
        message: t('update.downloaded'),
        detail: version,
        buttons: [t('update.restart'), t('update.later')],
        defaultId: 0,
        cancelId: 1
    };
    var parent = alive(mainWindow) && mainWindow.isVisible() && !mainWindow.isMinimized() ? mainWindow : null;
    (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)).then(function (result) {
        if (result.response === 0) {
            quitting = true;
            updates.install();
        }
    });
}

function setupUpdater() {
    updates.init({ onDownloaded: promptRestart });
    if (!app.isPackaged) {
        return;
    }
    setTimeout(updates.check, 20000);
    setInterval(updates.check, 6 * 60 * 60 * 1000);
}

function start() {
    config.load();
    if (config.get('disableGpu')) {
        app.disableHardwareAcceleration();
    } else {
        app.commandLine.appendSwitch('ignore-gpu-blocklist');
        app.commandLine.appendSwitch('enable-gpu-rasterization');
        app.commandLine.appendSwitch('enable-zero-copy');
    }
    app.setAppUserModelId('br.com.nicopel.prosa');
    pendingGroupLink = extractGroupLink(process.argv.slice(1));

    app.on('second-instance', function (event, argv) {
        showMain();
        openGroupLink(extractGroupLink(argv));
    });

    app.on('web-contents-created', function (event, contents) {
        contents.on('will-attach-webview', function (e) { e.preventDefault(); });
        contents.setWindowOpenHandler(function (details) {
            openExternalSafe(details.url);
            return { action: 'deny' };
        });
        contents.on('will-navigate', function (e, url) {
            var isMain = alive(mainWindow) && contents === mainWindow.webContents;
            if (!(isMain && isWhatsAppHost(url))) {
                e.preventDefault();
                if (isMain) {
                    openExternalSafe(url);
                }
            }
        });
    });

    app.on('before-quit', function () {
        quitting = true;
        config.flush();
    });
    app.on('will-quit', function () { globalShortcut.unregisterAll(); });
    app.on('window-all-closed', function () { app.quit(); });

    app.whenReady().then(function () {
        applyLanguage();
        setupSession();
        applyProxy();
        buildMenu();
        if (config.get('trayIcon')) {
            createTray();
        }
        createMainWindow();
        applyMute();
        if (lockConfigured()) {
            lockApp();
        }
        registerGlobalShortcut();
        applyAutostart();
        startIdleWatcher();
        setupUpdater();
        setTimeout(function () {
            var s = app.getGPUFeatureStatus();
            log.info('GPU: composição=' + s.gpu_compositing + ', rasterização=' + s.rasterization + ', canvas=' + s['2d_canvas']);
        }, 15000);
    });
}

log.initialize();
if (app.requestSingleInstanceLock()) {
    start();
} else {
    app.quit();
}
