// EmuDrive N8 — proceso principal (ventana, menús y diálogos). GPL-3.0-or-later.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const tarjeta = require('./src/tarjeta');

let win = null, estado = {}, saliendo = false;
const DATOS = () => app.getPath('userData');

function crearVentana() {
  win = new BrowserWindow({
    width: 768 + 16, height: 720 + 80, minWidth: 300, minHeight: 300, backgroundColor: '#101216',
    title: 'EmuDrive N8', icon: path.join(__dirname, 'ui', 'icono.png'), show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('close', e => {
    if (saliendo) return;
    e.preventDefault();
    win.webContents.send('accion', 'salir');            // la ventana guarda la partida (RESET) y cierra el .img
    setTimeout(() => { saliendo = true; if (win) win.destroy(); }, 8000);   // por si la ventana no contesta
  });
  menu();
}

function enviar(accion, dato) { if (win) win.webContents.send('accion', accion, dato); }
function radio(label, grupo, valor, extra) {
  return Object.assign({ label, type: 'radio', checked: estado[grupo] === valor, click: () => enviar('set', { [grupo]: valor }) }, extra || {});
}
function check(label, clave, extra) {
  return Object.assign({ label, type: 'checkbox', checked: !!estado[clave], click: i => enviar('set', { [clave]: i.checked }) }, extra || {});
}

function menu() {
  const recientes = (estado.recientes || []).map(r => ({ label: r, click: () => enviar('montar', r) }));
  const plantilla = [
    { label: 'Archivo', submenu: [
      { label: estado.montada ? 'Desmontar microSD' : 'Montar imagen de microSD (.img)…', accelerator: 'CmdOrCtrl+O',
        click: () => estado.montada ? enviar('desmontar') : elegirImagen() },
      { label: 'Montar unidad o carpeta (la microSD del lector del PC)…', accelerator: 'CmdOrCtrl+Shift+O', enabled: !estado.montada, click: elegirCarpeta },
      { label: 'Montadas recientemente', submenu: recientes.length ? recientes : [{ label: '(ninguna)', enabled: false }] },
      { type: 'separator' },
      { label: 'Elegir la BIOS (N8BIOS.BIN)…', click: elegirBios },
      { type: 'separator' },
      { label: 'Abrir la carpeta de datos', click: () => shell.openPath(DATOS()) },
      { type: 'separator' },
      { label: 'Salir', accelerator: 'Alt+F4', click: () => win.close() },
    ] },
    { label: 'Consola', submenu: [
      { label: 'RESET', accelerator: 'CmdOrCtrl+R', click: () => enviar('reset') },
      { label: 'RESET largo (volver al menú del cartucho)', accelerator: 'CmdOrCtrl+Alt+R', click: () => enviar('resetLargo') },
      { label: 'Apagar y encender', accelerator: 'CmdOrCtrl+Shift+R', click: () => enviar('ciclo') },
      { type: 'separator' },
      { label: 'Encender solo con la BIOS (sin microSD)', type: 'checkbox', checked: !!estado.soloBios, accelerator: 'CmdOrCtrl+B', click: () => enviar('soloBios') },
      { label: 'Pausa', accelerator: 'CmdOrCtrl+P', type: 'checkbox', checked: !!estado.pausa, click: () => enviar('pausa') },
      { type: 'separator' },
      radio('Modo NES (NTSC, 60 Hz)', 'modo', 'nes'),
      radio('Modo Famicom (NTSC, 60 Hz, sonido del cartucho)', 'modo', 'famicom'),
      radio('Modo Dendy / famiclón (50 Hz)', 'modo', 'dendy'),
      { type: 'separator' },
      check('Sonido de expansión del cartucho (VRC6, Namco 163, 5B)', 'exp'),
      { type: 'separator' },
      { label: 'Tiempos de la microSD', submenu: [
        radio('Como una microSD real (las paradas de la caché y los multijuegos duran lo que en la consola)', 'sd', 'real'),
        radio('Lenta (una tarjeta vieja o llena: el peor caso)', 'sd', 'lenta'),
        radio('Instantánea (sin esperas de la tarjeta)', 'sd', 'instantanea'),
      ] },
      { type: 'separator' },
      { label: 'Mapper real (Verilog del OpenFirmware)', submenu: [
        check('Usar el mapper real cuando haya modelo (más lento)', 'real', { accelerator: 'CmdOrCtrl+Shift+V' }),
        { label: estado.modelosInfo || '(sin modelos)', enabled: false },
        { label: 'Elegir la carpeta de modelos…', click: elegirModelos },
        { label: 'Volver a cargar los modelos', click: () => enviar('recargarModelos') },
        { type: 'separator' },
        radio('Reloj de la FPGA: automático (50 MHz, o 25 si el mapper no usa clk)', 'realMhz', 0),
        radio('Reloj de la FPGA: 50 MHz (como el cartucho)', 'realMhz', 50),
        radio('Reloj de la FPGA: 25 MHz (más rápido, tiempos menos finos)', 'realMhz', 25),
        { type: 'separator' },
        { label: 'Guardar el registro de IRQ (CSV)…', enabled: !!estado.hayIrq, click: guardarIrq },
      ] },
    ] },
    { label: 'Vídeo', submenu: [
      radio('Tamaño ×1', 'escala', 1, { accelerator: 'CmdOrCtrl+1' }),
      radio('Tamaño ×2', 'escala', 2, { accelerator: 'CmdOrCtrl+2' }),
      radio('Tamaño ×3', 'escala', 3, { accelerator: 'CmdOrCtrl+3' }),
      radio('Tamaño ×4', 'escala', 4, { accelerator: 'CmdOrCtrl+4' }),
      { label: 'Pantalla completa', accelerator: 'F11', click: () => { win.setFullScreen(!win.isFullScreen()); } },
      { type: 'separator' },
      radio('Imagen nítida', 'filtro', 'nitido'),
      radio('Imagen suavizada', 'filtro', 'suave'),
      radio('Líneas de TV', 'filtro', 'lineas'),
      check('Recortar 8 líneas arriba y abajo (como la TV)', 'recorte'),
      { type: 'separator' },
      radio('Paleta NES', 'paleta', 'nes'),
      { label: 'Cargar una paleta (.pal)…', click: elegirPaleta },
    ] },
    { label: 'Sonido', submenu: [
      check('Silenciar', 'mute', { accelerator: 'CmdOrCtrl+M' }),
      { type: 'separator' },
      radio('Volumen 100 %', 'volumen', 1), radio('Volumen 75 %', 'volumen', 0.75),
      radio('Volumen 50 %', 'volumen', 0.5), radio('Volumen 25 %', 'volumen', 0.25),
    ] },
    { label: 'Controles', submenu: [
      { label: 'Configurar los mandos…', accelerator: 'CmdOrCtrl+K', click: () => enviar('controles') },
    ] },
    { label: 'Herramientas', submenu: [
      ...(process.platform === 'win32' ? [{ label: 'Revisar la microSD (archivos en trozos)…', click: () => enviar('tarjeta') }, { type: 'separator' }] : []),
      { label: 'Medir los bancos de una ROM grande (.nes)…', click: elegirMedir },
      { label: 'Guardar la medición…', enabled: !!estado.midiendo, click: guardarMedir },
      { label: 'Terminar la medición', enabled: !!estado.midiendo, click: () => enviar('medirFin') },
    ] },
    { label: 'Ayuda', submenu: [
      { label: 'Teclas y uso', accelerator: 'F1', click: () => enviar('ayuda') },
      { label: 'Acerca de EmuDrive N8', click: () => enviar('acerca') },
      { label: 'Herramientas de desarrollo', accelerator: 'CmdOrCtrl+Shift+I', click: () => win.webContents.toggleDevTools(), visible: false },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(plantilla));
}

async function elegirImagen() {
  const r = await dialog.showOpenDialog(win, { title: 'Montar la imagen de la microSD',
    filters: [{ name: 'Imagen de microSD', extensions: ['img', 'ima', 'bin', 'raw'] }, { name: 'Todos los archivos', extensions: ['*'] }],
    properties: ['openFile'] });
  if (!r.canceled && r.filePaths[0]) enviar('montar', r.filePaths[0]);
}
async function elegirCarpeta() {
  const r = await dialog.showOpenDialog(win, { title: 'Elegir la unidad de la microSD (por ejemplo E:\\) o una carpeta con su contenido',
    properties: ['openDirectory'] });
  if (!r.canceled && r.filePaths[0]) enviar('montar', r.filePaths[0]);
}
async function elegirBios() {
  const r = await dialog.showOpenDialog(win, { title: 'Elegir la BIOS del cartucho (tu N8BIOS.BIN)',
    filters: [{ name: 'BIOS', extensions: ['bin', 'BIN'] }, { name: 'Todos los archivos', extensions: ['*'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return;
  const d = fs.readFileSync(r.filePaths[0]);
  if (d.length !== 0x4000 && d.length !== 0x8000) {
    dialog.showMessageBox(win, { type: 'error', title: 'EmuDrive N8', message: 'Ese archivo no parece la BIOS', detail: 'La copia de la BIOS de tu cartucho mide 16 KB o 32 KB.' });
    return;
  }
  fs.mkdirSync(DATOS(), { recursive: true });
  fs.writeFileSync(path.join(DATOS(), 'N8BIOS.BIN'), d);
  enviar('bios', path.join(DATOS(), 'N8BIOS.BIN'));
}
async function elegirModelos() {
  const r = await dialog.showOpenDialog(win, { title: 'Elegir la carpeta de modelos del mapper real (la que crea real/construir.py)',
    properties: ['openDirectory'] });
  if (!r.canceled && r.filePaths[0]) enviar('set', { modelos: r.filePaths[0] });
}
async function guardarIrq() {
  const r = await dialog.showSaveDialog(win, { title: 'Guardar el registro de IRQ del mapper real', defaultPath: 'irq.csv',
    filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (!r.canceled && r.filePath) enviar('irqCsv', r.filePath);
}
// medir los bancos de una ROM grande (src/medir.js): el .nes corre sin BIOS ni microSD
async function elegirMedir() {
  const r = await dialog.showOpenDialog(win, { title: 'Elegir la ROM (.nes) para medir sus bancos',
    filters: [{ name: 'ROM de NES', extensions: ['nes', 'NES'] }], properties: ['openFile'] });
  if (!r.canceled && r.filePaths[0]) enviar('medir', r.filePaths[0]);
}
async function guardarMedir() {
  const r = await dialog.showSaveDialog(win, { title: 'Guardar la medición de bancos', defaultPath: estado.medirNombre || 'medicion.bancos.gz',
    filters: [{ name: 'Medición de bancos', extensions: ['gz'] }] });
  if (!r.canceled && r.filePath) enviar('medirGuardar', r.filePath);
}
async function elegirPaleta() {
  const r = await dialog.showOpenDialog(win, { title: 'Cargar una paleta', filters: [{ name: 'Paleta', extensions: ['pal'] }], properties: ['openFile'] });
  if (!r.canceled && r.filePaths[0]) enviar('paleta', r.filePaths[0]);
}

ipcMain.on('estado', (e, s) => { estado = s; menu(); });
ipcMain.on('tamano', (e, w, h) => { if (win && !win.isFullScreen() && !win.isMaximized()) win.setContentSize(Math.round(w), Math.round(h)); });
ipcMain.on('cerrar', () => { saliendo = true; if (win) win.close(); });
ipcMain.handle('datos', () => DATOS());
ipcMain.handle('pedir-bios', () => elegirBios());
ipcMain.handle('pedir-imagen', () => elegirImagen());
ipcMain.handle('pedir-carpeta', () => elegirCarpeta());
ipcMain.handle('tarjeta', (e, modo, letra) => tarjeta.correr(modo, letra));
ipcMain.handle('pedir-unidad', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Elegir la unidad de la microSD (por ejemplo E:\\)', properties: ['openDirectory'] });
  return r.canceled ? '' : r.filePaths[0];
});
ipcMain.handle('pregunta', async (e, opts) => (await dialog.showMessageBox(win, opts)).response);

app.whenReady().then(crearVentana);
app.on('window-all-closed', () => app.quit());
