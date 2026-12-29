// Director's own window: no browser bar, the page goes up to the edge, and only Windows' three buttons sit on top of it.
// Runs in Electron. It is only a frame around the page; everything else stays in the server.
const { app, BrowserWindow, Menu, shell, screen, session, globalShortcut, desktopCapturer, ipcMain } = require('electron');
const fs = require('node:fs'), path = require('node:path');

const arg = (n) => (process.argv.find((a) => a.startsWith(`--${n}=`)) || '').slice(n.length + 3);
const url = arg('director-url'), data = arg('director-data'), root = path.join(__dirname, '..'), mac = process.platform === 'darwin';
app.setPath('userData', data); app.setName('Director AI'); app.setAppUserModelId('Director.App');

if (!app.requestSingleInstanceLock({ url })) app.exit(0);
else {
  let win = null, home = url;
  const file = path.join(data, 'place.json');
  const place = () => {
    try {
      const p = JSON.parse(fs.readFileSync(file, 'utf8')), on = screen.getAllDisplays().some(({ workArea: w }) => p.x < w.x + w.width - 80 && p.x + p.width > w.x + 80 && p.y >= w.y - 10 && p.y < w.y + w.height - 60);
      return on ? p : { width: p.width, height: p.height, max: p.max };
    } catch { return { width: 1500, height: 950 }; }
  };
  const web = (u) => { if (/^https?:\/\//i.test(u)) shell.openExternal(u); };
  const ours = (u) => { try { return new URL(u).origin === new URL(home).origin; } catch { return false; } };

  const open = () => {
    const { max, ...size } = place();
    const icon = process.platform === 'win32' ? require('./windows-icon.cjs')(data) : path.join(root, 'web', 'director.png');
    win = new BrowserWindow({
      ...size, minWidth: 560, minHeight: 480, show: false, title: 'Director AI', backgroundColor: '#0b0518', webPreferences: { preload: path.join(__dirname, 'window-preload.cjs') }, icon,
      titleBarStyle: 'hidden', ...(mac ? {} : { titleBarOverlay: { color: '#00000000', symbolColor: '#e4daf3', height: 53 } }),
    });
    if (process.platform === 'win32') win.setAppDetails({ appId: 'Director.App', appIconPath: icon, appIconIndex: 0, relaunchCommand: `"${process.env.ComSpec}" /c ""${path.join(root, 'Start Director.bat')}""`, relaunchDisplayName: 'Director AI' });
    if (max) win.maximize();
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => sheet?.close());
    win.on('close', () => { try { fs.writeFileSync(file, JSON.stringify({ ...win.getNormalBounds(), max: win.isMaximized() })); } catch {} });
    const page = win.webContents;
    page.setWindowOpenHandler(({ url: u }) => { web(u); return { action: 'deny' }; });
    page.on('will-navigate', (e) => { if (!ours(e.url)) { e.preventDefault(); web(e.url); } });
    page.on('context-menu', (e, p) => {
      const m = [p.isEditable && { role: 'cut' }, (p.isEditable || p.selectionText) && { role: 'copy' }, p.isEditable && { role: 'paste' }, p.mediaType === 'image' && { label: 'Copy picture', click: () => page.copyImageAt(p.x, p.y) }].filter(Boolean);
      if (m.length) Menu.buildFromTemplate(m).popup();
    });
    win.loadURL(home);
  };
  // Pointing: one key, in any program. It freezes the screen the mouse is on, and the user draws on that picture (web/point.js).
  let sheet = null, shot = null, busy = false, key = '';
  const point = async () => {
    if (sheet) return sheet.focus(); if (busy) return; busy = true;
    const inside = !!win && !win.isDestroyed() && win.isFocused(), on = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), size = { width: Math.round(on.size.width * on.scaleFactor), height: Math.round(on.size.height * on.scaleFactor) };
    try {
      const l = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size }), s = l.find((x) => x.display_id === String(on.id)) || l[screen.getAllDisplays().findIndex((d) => d.id === on.id)] || l[0];
      if (!s || s.thumbnail.isEmpty()) throw new Error('No picture of the screen.');
      shot = { picture: s.thumbnail.toJPEG(94), inside };
      sheet = new BrowserWindow({ ...on.bounds, show: false, frame: false, thickFrame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false, enableLargerThanScreen: true, title: 'Point at it', backgroundColor: '#000000', webPreferences: { preload: path.join(__dirname, 'window-preload.cjs') } });
      sheet.setAlwaysOnTop(true, 'screen-saver'); sheet.on('closed', () => { sheet = shot = null; }); sheet.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); sheet.webContents.on('will-navigate', (e) => e.preventDefault());
      sheet.webContents.on('did-fail-load', () => sheet?.close());
      await sheet.loadURL(new URL('/point.html', home).href);
    } catch (e) { sheet?.close(); console.error('pointing', e.message); } finally { busy = false; }
  };
  const from = (e) => ours(e.senderFrame?.url || '');
  ipcMain.handle('desk:key', (e, k) => {
    if (!from(e) || !/^(F\d{1,2})?$/.test(k)) return false;
    if (k === key && (!k || globalShortcut.isRegistered(k))) return true;
    globalShortcut.unregisterAll(); key = k; try { return !k || globalShortcut.register(k, point); } catch { return false; }
  });
  ipcMain.handle('desk:shot', (e) => (from(e) && sheet && e.sender === sheet.webContents ? shot : null));
  ipcMain.on('desk:ready', (e) => { if (sheet && e.sender === sheet.webContents) { sheet.setBounds(screen.getDisplayMatching(sheet.getBounds()).bounds); sheet.show(); sheet.focus(); sheet.moveTop(); } });
  ipcMain.on('desk:done', (e) => { if (sheet && e.sender === sheet.webContents) sheet.close(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());

  app.on('second-instance', (e, argv, cwd, more) => {
    if (!win || win.isDestroyed()) return;
    if (more?.url && more.url !== home) { home = more.url; win.loadURL(home); }
    if (win.isMinimized()) win.restore(); win.show(); win.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    // Never shown; it only carries the keys.
    Menu.setApplicationMenu(Menu.buildFromTemplate([...(mac ? [{ role: 'appMenu' }] : []), { role: 'editMenu' }, { label: 'View', submenu: [{ role: 'reload' }, { role: 'reload', accelerator: 'F5' }, { role: 'zoomIn' }, { role: 'zoomIn', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] }]));
    const may = ['notifications', 'clipboard-sanitized-write', 'fullscreen'];
    session.defaultSession.setPermissionRequestHandler((w, what, ok) => ok(may.includes(what)));
    session.defaultSession.setPermissionCheckHandler((w, what) => may.includes(what));
    open();
  });
}
