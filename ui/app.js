// EmuDrive N8 — ventana: emulación, vídeo, sonido, mandos y diálogos. GPL-3.0-or-later.
'use strict';
const { ipcRenderer, webUtils } = require('electron');
const fs = require('fs');
const path = require('path');
const { N8, esGT } = require('../src/n8');
const { Disco } = require('../src/disco');
const { DiscoCarpeta } = require('../src/carpeta');
let revisando = false, sinRevisar = false;   // revisarTarjeta
const PAL = require('../src/paleta');
const { NOMBRES } = require('../src/mappers');
const { Modelos } = require('../src/mapper_real');
const { Medicion } = require('../src/medir');

const $ = id => document.getElementById(id);
const BOTONES = ['A', 'B', 'Select', 'Start', 'Arriba', 'Abajo', 'Izquierda', 'Derecha'];   // bit 7 ... bit 0
const TURBOS = ['Turbo A', 'Turbo B'];                // A o B pulsados y soltados solos (15 veces por segundo)
const MODOS = { nes: 'NES', famicom: 'Famicom', dendy: 'Dendy / famiclón' };

// ------------------------------------------------------------------ ajustes
const DEF = {
  modo: 'nes', exp: false, escala: 3, filtro: 'nitido', recorte: false, paleta: 'nes', paletaRuta: '',
  mute: false, volumen: 1, recientes: [], bios: '',
  teclas: [
    { A: 'KeyX', B: 'KeyZ', Select: 'ShiftRight', Start: 'Enter', Arriba: 'ArrowUp', Abajo: 'ArrowDown', Izquierda: 'ArrowLeft', Derecha: 'ArrowRight', 'Turbo A': 'KeyV', 'Turbo B': 'KeyC' },
    { A: 'KeyK', B: 'KeyJ', Select: 'KeyU', Start: 'KeyI', Arriba: 'KeyW', Abajo: 'KeyS', Izquierda: 'KeyA', Derecha: 'KeyD', 'Turbo A': 'KeyL', 'Turbo B': 'KeyH' },
  ],
  pads: [
    { A: 'b0', B: 'b2', Select: 'b8', Start: 'b9', Arriba: 'b12', Abajo: 'b13', Izquierda: 'b14', Derecha: 'b15', 'Turbo A': 'b1', 'Turbo B': 'b3' },
    { A: 'b0', B: 'b2', Select: 'b8', Start: 'b9', Arriba: 'b12', Abajo: 'b13', Izquierda: 'b14', Derecha: 'b15', 'Turbo A': 'b1', 'Turbo B': 'b3' },
  ],
  mic: 'KeyM', turbo: 'Tab',
  // modo «mapper real»: carpeta de modelos de real/construir.py (vacía = la carpeta modelos junto al programa)
  real: false, modelos: '', realMhz: 0,
  sd: 'real',                         // tiempos de la microSD (1.18.5): 'real', 'lenta' o 'instantanea'
};
let A;
try { A = Object.assign(JSON.parse(JSON.stringify(DEF)), JSON.parse(localStorage.getItem('emudrive') || '{}')); } catch (e) { A = JSON.parse(JSON.stringify(DEF)); }
// ajustes de una versión anterior: completar las casillas nuevas (turbo)
for (let j = 0; j < 2; j++) for (const k of TURBOS) { if (A.teclas[j][k] === undefined) A.teclas[j][k] = DEF.teclas[j][k]; if (A.pads[j][k] === undefined) A.pads[j][k] = DEF.pads[j][k]; }
function guardarAjustes() { localStorage.setItem('emudrive', JSON.stringify(A)); publicarEstado(); }

// ------------------------------------------------------------------ máquina
const n8 = new N8();

// Trucos Game Genie desactivados (OpenFirmware 1.2.0): en el cartucho los guarda la pila de la SRAM; aquí, un archivo en
// la carpeta de datos, para que se recuerden al cerrar EmuDrive. Se lee al abrir y se escribe cuando cambian.
let rutaTrucos = '', trucosGuardados = null;
ipcRenderer.invoke('datos').then(d => {
  rutaTrucos = path.join(d, 'trucos-gg.bin');
  try { const b = fs.readFileSync(rutaTrucos); if (n8.ponerTrucos(b)) trucosGuardados = Buffer.from(b); } catch (e) {}
}).catch(() => {});
function guardarTrucos() {
  if (!rutaTrucos) return;
  const b = Buffer.from(n8.trucos());
  if (!esGT(b) || (trucosGuardados && b.equals(trucosGuardados))) return;
  try { fs.mkdirSync(path.dirname(rutaTrucos), { recursive: true }); fs.writeFileSync(rutaTrucos, b); trucosGuardados = b; } catch (e) {}
}
setInterval(guardarTrucos, 3000);
window.addEventListener('beforeunload', guardarTrucos);
let disco = null, rutaImg = '', pausa = false, turbo = false, ocupado = false, pendiente = '', soloBios = false;
let tablaColor = PAL.tabla(PAL.NES);
n8.onEvento = (t, d) => {
  if (t === 'juego') {
    $('b_juego').textContent = `Mapper ${d.mapper} · ${d.nombre}` + (d.real ? ' · REAL' : '');
    $('b_juego').title = d.real ? `Verilog: ${d.real.archivo} (OpenFirmware ${d.real.info.openfirmware})` : '';
    if (d.real) aviso(`Mapper real: <b>${d.real.archivo}</b> (OpenFirmware ${d.real.info.openfirmware}, ${n8.real.mhz} MHz). Va más lento que el modo rápido.`);
    else ocultarAviso();
    publicarEstado();
  }
  else if (t === 'real_sin_modelo') aviso(`No hay modelo del mapper real para el <b>mapper ${d}</b>: va en modo rápido.`, false, 5000);
  else if (t === 'real_error') aviso(`El modelo del mapper ${d.mapper} ha fallado (${d.error}): va en modo rápido.`, true, 6000);
  else if (t === 'menu') $('b_juego').textContent = 'Menú';
  else if (t === 'sin_mapper') {
    $('b_juego').textContent = `Mapper ${d} (sin soporte)`;
    aviso(`Este juego usa el <b>mapper ${d}</b>, que EmuDrive N8 todavía no tiene.<br>Pulsa <kbd>Ctrl</kbd>+<kbd>R</kbd> (RESET) para volver al menú.`, true, 0);
  } else if (t === 'os_protegido') {
    $('b_juego').textContent = 'OS de fábrica protegido';
    aviso('El <b>OS.BIN</b> de la tarjeta es un sistema de fábrica protegido (el v13 o uno basado en él, como MGR NES OS).<br>' +
      'Solo arranca con el cargador del 255.RBF de fábrica, que EmuDrive N8 no tiene: usa el OpenFirmware.', true, 0);
  } else if (t === 'cuelgue') aviso(`La CPU se ha parado (opcode $${d.op.toString(16).toUpperCase()} en $${d.pc.toString(16).toUpperCase()}). Pulsa RESET.`, true, 0);
};
n8.setModo(A.modo); n8.setExp(A.exp); n8.setSd(A.sd || 'real');

// ------------------------------------------------------------------ mapper real
const modelos = new Modelos();
// por defecto: la carpeta modelos junto a «EmuDrive N8.exe» (el .zip la trae con todos los mappers) o, desde el código,
// la de real/construir.py en la raíz del repositorio
function carpetaModelos() {
  if (A.modelos) return A.modelos;
  return __dirname.includes('app.asar') ? path.join(path.dirname(process.execPath), 'modelos') : path.join(__dirname, '..', 'modelos');
}
async function cargarModelos(avisar) {
  await modelos.cargar(carpetaModelos());
  n8.modelos = modelos; n8.realOn = !!A.real; n8.realMhz = A.realMhz || 0;
  publicarEstado();
  if (!avisar) return;
  const err = modelos.errores.length ? `<br>Con errores: ${modelos.errores.join('; ')}` : '';
  if (!A.real) aviso('Mapper real desactivado: los juegos van en modo rápido.');
  else if (!modelos.lista.length) aviso(`Mapper real activado, pero no hay modelos en <b>${carpetaModelos()}</b>. Créalos con <i>real/construir.py</i>.${err}`, true, 8000);
  else aviso(`Mapper real activado para: ${modelos.resumen()}. Se usa al lanzar un juego con ese mapper.${err}`, false, 6000);
}
function textoModelos() {
  return modelos.lista.length ? `Modelos: ${modelos.resumen()}` : `Sin modelos en ${carpetaModelos()}`;
}

function cargarBios() {
  const r = A.bios || '';
  if (!r || !fs.existsSync(r)) { n8.bios = null; return false; }
  try { n8.setBios(fs.readFileSync(r)); return true; } catch (e) { n8.bios = null; return false; }
}
function cargarPaleta() {
  if (A.paleta === 'pal' && A.paletaRuta && fs.existsSync(A.paletaRuta)) {
    try { tablaColor = PAL.tabla(PAL.desdePal(fs.readFileSync(A.paletaRuta))); return; } catch (e) {}
  }
  A.paleta = 'nes'; tablaColor = PAL.tabla(PAL.NES);
}

// ------------------------------------------------------------------ montar / desmontar (con la partida a salvo)
// Si hay un juego en marcha, RESET largo y dejar que el OS guarde la partida en la SD (como en la consola real). Largo
// para que vuelva al menú también con la opción «RESET reinicia el juego» del OS 1.2.1.
function asegurarPartida() {
  if (!n8.on || !n8.mapper) return 0;
  n8.reset(true);
  let ult = n8.sd.escrituras, quieto = 0, f = 0;
  for (; f < 1200; f++) {
    n8.runFrame();
    if (n8.sd.escrituras !== ult) { ult = n8.sd.escrituras; quieto = 0; } else quieto++;
    if (f > 120 && quieto > 90) break;
  }
  return n8.sd.escrituras;
}
// Unidad o carpeta: copiar a la tarjeta real lo que el OS cambió (partidas, ajustes). Devuelve false si falló.
function sincronizar() {
  if (!disco || !disco.carpeta) return true;
  try {
    const w = disco.sincronizar();
    if (w.length) aviso(`Guardado en ${rutaCorta()}: ${w.slice(0, 3).map(x => path.basename(x)).join(', ')}${w.length > 3 ? ` y ${w.length - 3} más` : ''}.`);
    return true;
  } catch (e) {
    aviso(`No se pudo escribir en ${rutaCorta()} (${e.message}). La microSD sigue montada: vuelve a meter la tarjeta y desmonta otra vez.`, true, 0);
    return false;
  }
}
function rutaCorta() { return disco && disco.carpeta ? (path.parse(rutaImg).root === rutaImg ? 'la unidad ' + rutaImg : path.basename(rutaImg)) : path.basename(rutaImg); }
function desmontar(silencio) {
  if (!disco) return true;
  const w = asegurarPartida();
  if (disco.carpeta && !sincronizar()) return false;
  n8.apagar(); n8.desmontar(); soloBios = false;
  const disco0 = disco; disco.cerrar(); disco = null;
  if (!silencio && !(disco0 && disco0.carpeta)) aviso(w ? 'Partida guardada en la imagen. microSD desmontada.' : 'microSD desmontada.');
  else if (!silencio && !$('aviso').textContent.startsWith('Guardado')) aviso('microSD desmontada.');
  rutaImg = ''; $('b_juego').textContent = '';
  portada(); publicarEstado();
  return true;
}
// Solo la BIOS: la consola se enciende sin microSD (la imagen montada, si la hay, se queda abierta para luego).
function ponerSoloBios(on) {
  if (on === soloBios) return;
  if (on) {
    if (!cargarBios()) { aviso('Primero elige la BIOS: <i>Archivo → Elegir la BIOS</i>.', true); ipcRenderer.invoke('pedir-bios'); return; }
    asegurarPartida();
    soloBios = true; n8.desmontar(); n8.encender(); pausa = false;
    aviso('Encendida solo con la BIOS (sin microSD).');
  } else {
    soloBios = false;
    if (disco) { n8.montar(disco); n8.encender(); aviso('microSD otra vez dentro: consola encendida de nuevo.'); }
    else { n8.apagar(); aviso('Consola apagada.'); }
  }
  portada(); publicarEstado();
}
function montar(ruta) {
  if (disco && !desmontar(true)) return;
  soloBios = false;
  if (!cargarBios()) { pendiente = ruta; portada(); aviso('Primero elige la BIOS del cartucho (tu <b>N8BIOS.BIN</b>): <i>Archivo → Elegir la BIOS</i>.', true); ipcRenderer.invoke('pedir-bios'); return; }
  let esDir = false; try { esDir = fs.statSync(ruta).isDirectory(); } catch (e) {}
  try { disco = esDir ? new DiscoCarpeta(ruta) : new Disco(ruta); }
  catch (e) { aviso('No se pudo abrir: ' + e.message, true); return; }
  if (esDir && !fs.existsSync(path.join(ruta, 'EDFC'))) aviso('Ojo: en esa carpeta no hay <b>EDFC</b>; la BIOS no encontrará el OS.', true, 6000);
  if (!esDir && disco.sectors < 2048) { disco.cerrar(); disco = null; aviso('Esa imagen es demasiado pequeña para ser una microSD.', true); return; }
  rutaImg = ruta;
  A.recientes = [ruta].concat(A.recientes.filter(r => r !== ruta)).slice(0, 8);
  n8.montar(disco); n8.encender();
  pausa = false;
  portada(); guardarAjustes();
  if (!esDir || fs.existsSync(path.join(ruta, 'EDFC'))) aviso(esDir ? `Montada ${rutaCorta()} (${disco.archivos} archivos). Los cambios se copian a la tarjeta al desmontar.` : 'microSD montada: ' + path.basename(ruta));
  if (esDir && process.platform === 'win32' && path.parse(ruta).root === ruta && !sinRevisar) setTimeout(() => revisarTarjeta(true), 1500);
  sinRevisar = false;
}

// ------------------------------------------------------------------ archivos en trozos en la microSD real
// La BIOS y el OS leen EDFC/OS.BIN, EDFC/OSX.BIN, EDFC/MAPS/*.RBF y EDFC/STATES/* de un tirón: si están en trozos, el cartucho falla («RBF
// fragmentado en la SD») aunque en EmuDrive todo vaya bien (su SD virtual nunca tiene trozos). Al montar una unidad
// se revisa sola (auto: solo avisa si hay algo); el menú Herramientas lo hace a mano. Juntar: src/tarjeta.js.
async function revisarTarjeta(auto) {
  if (revisando) return;
  let raiz = disco && disco.carpeta && path.parse(rutaImg).root === rutaImg ? rutaImg : '';
  if (!raiz) {
    if (auto) return;
    raiz = await ipcRenderer.invoke('pedir-unidad');
    if (!raiz) return;
    if (path.parse(raiz).root !== raiz) { aviso('Elige la unidad de la microSD (por ejemplo <b>E:\\</b>), no una carpeta: esto solo sirve para la tarjeta.', true); return; }
  }
  revisando = true;
  try {
    const letra = raiz[0];
    if (!auto) aviso('Revisando ' + raiz + '…', false, 0);
    const r = await ipcRenderer.invoke('tarjeta', 'revisar', letra);
    if (r.error) { if (!auto) aviso(r.error, true, 0); return; }
    const mal = r.archivos.filter(a => a.estado !== 'bien');
    if (!mal.length) { if (!auto) aviso(`${raiz}: los ${r.archivos.length} archivos que el cartucho lee de un tirón están seguidos.`); return; }
    const lista = mal.map(a => '  ' + a.archivo + ': ' + (a.estado.startsWith('error') ? a.estado : a.trozos + ' trozos')).join('\n');
    const resp = await ipcRenderer.invoke('pregunta', { type: 'warning', title: 'EmuDrive N8',
      message: `En ${raiz} hay archivos en trozos`,
      detail: lista + '\n\nEl cartucho los lee de un tirón: en la consola fallarán («RBF fragmentado en la SD» o pantalla negra), ' +
        'aunque en EmuDrive vayan bien.\n\nEmuDrive puede juntarlos con la desfragmentación de Windows, sin formatear. ' +
        'Windows pedirá permiso de administrador. Antes, haz una copia de EDFC\\SAVE (tus partidas).' +
        (disco && rutaImg === raiz ? '\n\nLa tarjeta se desmonta (guardando la partida) y se vuelve a montar al terminar.' : ''),
      buttons: ['Juntarlos', 'Ahora no'], defaultId: 0, cancelId: 1 });
    if (resp !== 0) return;
    const estabaMontada = !!disco && rutaImg === raiz;
    if (estabaMontada && !desmontar(true)) return;
    aviso('Juntando los archivos… acepta el permiso de administrador que pide Windows.', false, 0);
    const j = await ipcRenderer.invoke('tarjeta', 'juntar', letra);
    if (estabaMontada) { sinRevisar = true; montar(raiz); }
    if (j.error) aviso(j.error, true, 0);
    else {
      const t = x => j.archivos.filter(a => a.estado === x).map(a => a.archivo);
      const junto = t('junto'), hueco = t('sin_hueco'), siguen = t('trozos');
      const errores = j.archivos.filter(a => a.estado.startsWith('error')).map(a => a.archivo + ' (' + a.estado.slice(7) + ')');
      let html = junto.length ? `Juntados: <b>${junto.join(', ')}</b>.` : 'No se juntó ninguno.';
      if (hueco.length) html += `<br>Sin un hueco libre donde quepan seguidos: <b>${hueco.join(', ')}</b>. Libera espacio en la tarjeta o formatéala y copia EDFC la primera.`;
      if (siguen.length) html += `<br>Siguen en trozos: <b>${siguen.join(', ')}</b>.`;
      if (errores.length) html += `<br>Errores: ${errores.join('; ')}.`;
      aviso(html, !!(hueco.length || siguen.length || errores.length), 0);
    }
  } finally { revisando = false; }
}
function cicloEncendido() {
  if (!disco && !soloBios) return;
  asegurarPartida(); sincronizar();
  n8.encender(); aviso('Consola encendida de nuevo.');
}
function cambiarModo(m) {
  if (m === A.modo) return;
  asegurarPartida(); sincronizar();
  A.modo = m; A.exp = (m === 'famicom');
  n8.setModo(m); n8.setExp(A.exp);
  if (disco || soloBios) n8.encender();
  ajustarAudio();
  aviso(`Modo ${MODOS[m]}` + (disco || soloBios ? ': consola encendida de nuevo.' : '.'));
  guardarAjustes();
}

// ------------------------------------------------------------------ vídeo
const cv = $('pantalla'), ctx = cv.getContext('2d', { alpha: false });
let img = ctx.createImageData(256, 240), px = new Uint32Array(img.data.buffer), nuevo = false;
function dibujar() {
  const fb = n8.ppu.fb, t = tablaColor;
  for (let i = 0; i < 61440; i++) px[i] = t[fb[i] & 0x1FF];
  if (A.recorte) ctx.putImageData(img, 0, -8, 0, 8, 256, 224); else ctx.putImageData(img, 0, 0);
}
function ajustarVista() {
  const h = A.recorte ? 224 : 240;
  if (cv.height !== h) cv.height = h;
  const m = $('marco');
  m.classList.toggle('suave', A.filtro === 'suave'); m.classList.toggle('lineas', A.filtro === 'lineas');
  const esc = $('escena'), aw = esc.clientWidth, ah = esc.clientHeight;
  // 8:7 de los píxeles de la NES: la imagen se ve un poco más ancha, como en la TV
  const ancho = 256 * 8 / 7;
  let s = Math.min(aw / ancho, ah / h);
  if (!document.fullscreenElement && !esPantallaCompleta()) s = Math.min(s, A.escala);
  s = Math.max(s, 0.5);
  m.style.width = Math.floor(ancho * s) + 'px'; m.style.height = Math.floor(h * s) + 'px';
  m.style.setProperty('--px', s + 'px');
}
function esPantallaCompleta() { return window.innerHeight >= screen.height - 2 && window.innerWidth >= screen.width - 2; }
function pedirTamano() { const h = A.recorte ? 224 : 240; ipcRenderer.send('tamano', 256 * 8 / 7 * A.escala + 0, h * A.escala + 26); }
window.addEventListener('resize', ajustarVista);

// ------------------------------------------------------------------ sonido (marca el ritmo de la emulación)
let tAudio = 0, actx = null, nodo = null, ring = new Float32Array(16384), rLee = 0, rEsc = 0;
function enCola() { return (rEsc - rLee + ring.length) % ring.length; }
function empuja(x) { const n = (rEsc + 1) % ring.length; if (n !== rLee) { ring[rEsc] = x; rEsc = n; } }
function ajustarAudio() {
  n8.apu.out = empuja; n8.apu.mute = A.mute; n8.apu.volume = A.volumen * 1.8;
  if (actx) n8.apu.setRate(actx.sampleRate);
}
function iniciarAudio() {
  if (actx) return;
  try {
    actx = new AudioContext({ latencyHint: 'interactive' });
    nodo = actx.createScriptProcessor(1024, 0, 2);
    nodo.onaudioprocess = e => {
      tAudio = performance.now();
      const L = e.outputBuffer.getChannelData(0), R = e.outputBuffer.getChannelData(1), N = L.length;
      // emular hasta tener muestras para este bloque (y un poco de colchón)
      let k = 0;
      // con el mapper real no: cada cuadro tarda más que el bloque de sonido y la ventana dejaría de contestar
      // (lo lleva bucle(), un cuadro por pantalla)
      while (enCola() < N * 2 && k < 4 && puedeCorrer() && !n8.real) { paso(); k++; }
      for (let i = 0; i < N; i++) {
        let v = 0;
        if (rLee !== rEsc) { v = ring[rLee]; rLee = (rLee + 1) % ring.length; }
        L[i] = R[i] = v;
      }
    };
    nodo.connect(actx.destination);
    ajustarAudio();
  } catch (e) { actx = null; }
}
function puedeCorrer() { return n8.on && !pausa && !ocupado && !turbo; }
let cuadros = 0, tFps = performance.now();
function paso() { leerMandos(); n8.runFrame(); if (medicion) medicion.fotograma(); nuevo = true; cuadros++; }

// sin sonido (o con la ventana sin foco de audio): ritmo por reloj
let tUlt = performance.now(), deuda = 0;
function bucle(t) {
  // el sonido marca el ritmo si de verdad está pidiendo muestras (si no, el reloj)
  const audioVa = actx && actx.state === 'running' && t - tAudio < 120;
  if (n8.on && !pausa && !ocupado) {
    if (turbo) { const g = n8.apu.mute; n8.apu.mute = true; for (let i = 0; i < (n8.real ? 1 : 4); i++) paso(); n8.apu.mute = g; rLee = rEsc; }
    else if (!audioVa || n8.real) {
      deuda += (t - tUlt) * n8.fps / 1000;
      let k = 0; while (deuda >= 1 && k < (n8.real ? 1 : 4)) { paso(); deuda -= 1; k++; }
      if (deuda > 4 || n8.real) deuda = Math.min(deuda, 1);
    }
  }
  tUlt = t;
  if (nuevo) { dibujar(); nuevo = false; }
  if (t - tFps > 1000) { $('b_fps').textContent = n8.on ? `${Math.round(cuadros * 1000 / (t - tFps))} fps` : ''; cuadros = 0; tFps = t; }
  requestAnimationFrame(bucle);
}

// ------------------------------------------------------------------ mandos
const teclas = new Set();
let esperando = null;      // casilla del diálogo de controles esperando una tecla/botón
window.addEventListener('keydown', e => {
  if (esperando) { capturar(e); return; }
  if (document.querySelector('dialog[open]')) return;
  teclas.add(e.code);
  if (e.code === A.turbo) { turbo = true; e.preventDefault(); }
  if (usada(e.code)) e.preventDefault();
  iniciarAudio(); if (actx && actx.state !== 'running') actx.resume();
});
window.addEventListener('keyup', e => { teclas.delete(e.code); if (e.code === A.turbo) turbo = false; });
window.addEventListener('blur', () => { teclas.clear(); turbo = false; });
function usada(code) { return A.teclas.some(t => Object.values(t).includes(code)) || code === A.mic || code === A.turbo; }
function padsConectados() { return Array.from(navigator.getGamepads ? navigator.getGamepads() : []).filter(Boolean); }
function botonPad(gp, c) {
  if (!gp || !c) return false;
  if (c[0] === 'b') { const b = gp.buttons[+c.slice(1)]; return !!(b && (b.pressed || b.value > 0.5)); }
  // ejes: a0- a0+ a1- a1+
  const ax = gp.axes[+c.slice(1, -1)]; if (ax === undefined) return false;
  return c.endsWith('-') ? ax < -0.5 : ax > 0.5;
}
function leerMandos() {
  const gps = padsConectados();
  for (let j = 0; j < 2; j++) {
    let m = 0;
    const gp = gps[j];
    BOTONES.forEach((b, i) => {
      if (teclas.has(A.teclas[j][b]) || botonPad(gp, A.pads[j][b])) m |= 0x80 >> i;
      // el stick izquierdo también mueve la cruceta
      if (gp && i >= 4) { const ax = gp.axes; if ((i === 4 && ax[1] < -0.5) || (i === 5 && ax[1] > 0.5) || (i === 6 && ax[0] < -0.5) || (i === 7 && ax[0] > 0.5)) m |= 0x80 >> i; }
    });
    // turbo: 2 cuadros pulsado y 2 suelto
    if (((n8.ppu.frame >> 1) & 1) === 0) {
      if (teclas.has(A.teclas[j]['Turbo A']) || botonPad(gp, A.pads[j]['Turbo A'])) m |= 0x80;
      if (teclas.has(A.teclas[j]['Turbo B']) || botonPad(gp, A.pads[j]['Turbo B'])) m |= 0x40;
    }
    if ((m & 0x0C) === 0x0C) m &= ~0x0C; if ((m & 0x03) === 0x03) m &= ~0x03;     // arriba+abajo o izq+der a la vez: no
    n8.pads[j] = m;
  }
  n8.mic = teclas.has(A.mic);
}

// ------------------------------------------------------------------ diálogo de controles
let jug = 0;
function nombreTecla(c) {
  if (!c) return '—';
  if (c[0] === 'b' && /^b\d+$/.test(c)) return 'Botón ' + c.slice(1);
  if (/^a\d+[+-]$/.test(c)) return 'Eje ' + c.slice(1, -1) + (c.endsWith('-') ? ' −' : ' +');
  return c.replace(/^Key/, '').replace(/^Digit/, '').replace('Arrow', '').replace('Right', ' der.').replace('Left', ' izq.')
    .replace('Up', '↑').replace('Down', '↓').replace('Enter', 'Intro').replace('Space', 'Espacio').replace('Shift', 'Mayús').replace('Control', 'Ctrl');
}
function pintarControles() {
  const tb = $('t_controles').tBodies[0]; tb.innerHTML = '';
  for (const b of BOTONES.concat(TURBOS)) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${b}</td><td><button class="tecla" data-btn="${b}" data-tipo="k">${nombreTecla(A.teclas[jug][b])}</button></td>` +
      `<td><button class="tecla" data-btn="${b}" data-tipo="p">${nombreTecla(A.pads[jug][b])}</button></td>`;
    tb.appendChild(tr);
  }
  document.querySelectorAll('.pestanas button').forEach(x => x.classList.toggle('sel', +x.dataset.j === jug));
  document.querySelector('[data-btn=mic]').textContent = nombreTecla(A.mic);
  document.querySelector('[data-btn=turbo]').textContent = nombreTecla(A.turbo);
}
$('d_controles').addEventListener('click', e => {
  const t = e.target;
  if (t.dataset.j !== undefined && t.closest('.pestanas')) { jug = +t.dataset.j; pintarControles(); return; }
  if (t.classList.contains('tecla')) {
    document.querySelectorAll('.tecla.esperando').forEach(x => x.classList.remove('esperando'));
    esperando = { btn: t.dataset.btn, tipo: t.dataset.tipo, el: t }; t.classList.add('esperando'); t.textContent = t.dataset.tipo === 'p' ? 'Pulsa un botón…' : 'Pulsa una tecla…';
    if (t.dataset.tipo === 'p') esperarPad();
  }
});
function fijar(valor) {
  const { btn, tipo } = esperando;
  if (btn === 'mic' || btn === 'turbo') A[btn] = valor;
  else if (tipo === 'k') A.teclas[jug][btn] = valor; else A.pads[jug][btn] = valor;
  esperando = null; guardarAjustes(); pintarControles();
}
function capturar(e) {
  e.preventDefault(); e.stopPropagation();
  if (e.code === 'Escape') { esperando = null; pintarControles(); return; }
  if (e.code === 'Delete') { fijar(''); return; }
  if (esperando.tipo === 'k') fijar(e.code);
}
function esperarPad() {
  const base = padsConectados().map(g => ({ b: g.buttons.map(x => x.pressed), a: g.axes.slice() }));
  const mira = () => {
    if (!esperando || esperando.tipo !== 'p') return;
    const gps = padsConectados();
    for (let g = 0; g < gps.length; g++) {
      const gp = gps[g];
      for (let i = 0; i < gp.buttons.length; i++) if (gp.buttons[i].pressed && !(base[g] && base[g].b[i])) { fijar('b' + i); return; }
      for (let i = 0; i < gp.axes.length; i++) if (Math.abs(gp.axes[i]) > 0.7 && !(base[g] && Math.abs(base[g].a[i]) > 0.7)) { fijar('a' + i + (gp.axes[i] < 0 ? '-' : '+')); return; }
    }
    requestAnimationFrame(mira);
  };
  if (!padsConectados().length) { esperando.el.textContent = 'Conecta un mando y pulsa…'; }
  requestAnimationFrame(mira);
}
$('c_def').onclick = () => { A.teclas[jug] = Object.assign({}, DEF.teclas[jug]); A.pads[jug] = Object.assign({}, DEF.pads[jug]); if (jug === 0) { A.mic = DEF.mic; A.turbo = DEF.turbo; } guardarAjustes(); pintarControles(); };
$('c_ok').onclick = () => { esperando = null; $('d_controles').close(); };
$('d_controles').addEventListener('close', () => { esperando = null; });

// ------------------------------------------------------------------ avisos y portada
let tAviso = 0;
function aviso(html, error, ms) {
  const a = $('aviso'); a.innerHTML = html; a.hidden = false; a.classList.toggle('error', !!error);
  clearTimeout(tAviso); if (ms !== 0) tAviso = setTimeout(() => { a.hidden = true; }, ms || 3500);
}
function ocultarAviso() { $('aviso').hidden = true; }
function portada() {
  const b = cargarBios();
  $('p_bios').classList.toggle('ok', b); $('t_bios').textContent = b ? path.basename(A.bios) + ' (16 KB)' : 'Sin elegir: la copia de la BIOS de tu cartucho (N8BIOS.BIN, 16 o 32 KB)';
  $('p_img').classList.toggle('ok', !!disco); $('t_img').textContent = disco ? (disco.carpeta ? rutaCorta() : path.basename(rutaImg)) : 'Sin montar';
  $('portada').hidden = !!((disco || soloBios || medicion) && n8.on);
  $('b_img').textContent = soloBios ? 'Solo BIOS (sin microSD)' : disco ? (disco.carpeta ? rutaCorta() + ' (unidad/carpeta)' : path.basename(rutaImg)) : 'Sin microSD';
}
document.addEventListener('click', e => {
  const acc = e.target.dataset && e.target.dataset.acc;
  if (acc === 'bios') ipcRenderer.invoke('pedir-bios');
  if (acc === 'montar') ipcRenderer.invoke('pedir-imagen');
  if (acc === 'carpeta') ipcRenderer.invoke('pedir-carpeta');
  iniciarAudio(); if (actx && actx.state !== 'running') actx.resume();
});
// arrastrar un .img
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault();
  const f = e.dataTransfer.files[0]; const r = f && (webUtils ? webUtils.getPathForFile(f) : f.path); if (r) { iniciarAudio(); montar(r); }
});

function info(html) { $('info_txt').innerHTML = html; $('d_info').showModal(); }
const AYUDA = () => `<h2>Teclas y uso</h2>
<p><b>Montar:</b> <i>Archivo → Montar microSD</i> (o arrastra el .img). La consola se enciende con tu BIOS y el menú del cartucho.
Las partidas se guardan solas en el .img: al desmontar, cambiar de modo o cerrar, EmuDrive pulsa RESET y deja que el OS las escriba.</p>
<table>
<tr><td>Mando 1</td><td>${BOTONES.map(b => b + ' ' + nombreTecla(A.teclas[0][b])).join(' · ')}</td></tr>
<tr><td>Mando 2</td><td>${BOTONES.map(b => b + ' ' + nombreTecla(A.teclas[1][b])).join(' · ')}</td></tr>
<tr><td>RESET</td><td><kbd>Ctrl</kbd>+<kbd>R</kbd> (vuelve al menú del cartucho; en los multicartuchos «por reset» pasa al juego siguiente; con la opción «RESET reinicia el juego» del OS, reinicia el juego y tres seguidos vuelven al menú)</td></tr>
<tr><td>RESET largo</td><td><kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd> (siempre al menú)</td></tr>
<tr><td>Solo la BIOS</td><td><kbd>Ctrl</kbd>+<kbd>B</kbd> (enciende sin microSD, para probar la BIOS)</td></tr>
<tr><td>Turbo</td><td>Turbo A / Turbo B en <i>Controles</i> (mando 1: ${nombreTecla(A.teclas[0]['Turbo A'])} / ${nombreTecla(A.teclas[0]['Turbo B'])})</td></tr>
<tr><td>Pausa</td><td><kbd>Ctrl</kbd>+<kbd>P</kbd></td></tr>
<tr><td>Avance rápido</td><td>mantener <kbd>${nombreTecla(A.turbo)}</kbd></td></tr>
<tr><td>Micrófono</td><td>mantener <kbd>${nombreTecla(A.mic)}</kbd> (modo Famicom)</td></tr>
<tr><td>Pantalla completa</td><td><kbd>F11</kbd></td></tr>
</table>`;
const ACERCA = () => `<h2>EmuDrive N8 1.10</h2>
<p>Emulador del cartucho EverDrive N8 (clon) con tu BIOS, el OS y los juegos de una imagen de microSD.</p>
<p>Modos: <b>NES</b> (NTSC 60 Hz, sin sonido del cartucho), <b>Famicom</b> (NTSC 60 Hz, con sonido del cartucho y micrófono) y
<b>Dendy / famiclón</b> (50 Hz con los tiempos del Dendy).</p>
<p>Mappers: ${Object.keys(NOMBRES).map(k => k + ' ' + NOMBRES[k]).join(', ')}.</p>
<p>El modelo del cartucho sigue <i>tools/bios/maquina.py</i> del proyecto OpenFirmware (GPL-3.0). La BIOS no viene con el programa:
se usa la copia de tu cartucho. Licencia GPL-3.0-or-later.</p>`;

// ------------------------------------------------------------------ medir los bancos de una ROM grande (src/medir.js)
// El .nes corre directamente, sin BIOS ni microSD. La RAM con batería se guarda en la carpeta de datos (medir/*.sav)
// y, al terminar o cerrar, también la medición (medir/*.bancos.gz), por si no se guardó a mano.
let medicion = null, dirMedir = '';
ipcRenderer.invoke('datos').then(d => { dirMedir = path.join(d, 'medir'); }).catch(() => {});
const rutaSav = () => path.join(dirMedir, medicion.nombre.replace(/\.nes$/i, '') + '.sav');
function empezarMedir(ruta) {
  if (disco && !desmontar(true)) return;
  terminarMedir();
  soloBios = false;
  let sav = null;
  const nombre = path.basename(ruta);
  try { sav = fs.readFileSync(path.join(dirMedir, nombre.replace(/\.nes$/i, '') + '.sav')); } catch (e) {}
  try { medicion = new Medicion(n8, fs.readFileSync(ruta), nombre, sav); }
  catch (e) { medicion = null; aviso('No se pudo abrir la ROM: ' + e.message, true); portada(); publicarEstado(); return; }
  pausa = false;
  $('b_juego').textContent = nombre + ' (midiendo bancos)';
  $('b_img').textContent = 'Sin microSD';
  aviso(`Midiendo los bancos de <b>${nombre}</b> (${medicion.nombreMapper()}). Juega normalmente; al acabar, ` +
    '<i>Herramientas → Guardar la medición</i>.', false, 8000);
  portada(); publicarEstado();
}
function guardarSavMedir() {
  if (!medicion || !dirMedir) return;
  try { fs.mkdirSync(dirMedir, { recursive: true }); fs.writeFileSync(rutaSav(), medicion.sav()); } catch (e) {}
}
function guardarMedir(ruta) {
  if (!medicion) return;
  guardarSavMedir();
  try { fs.writeFileSync(ruta, medicion.comprimido()); aviso(`Medición guardada (${Math.round(medicion.cuadro / n8.fps / 60)} min de juego): ${path.basename(ruta)}`); }
  catch (e) { aviso('No se pudo guardar: ' + e.message, true); }
}
function terminarMedir(avisar) {
  if (!medicion) return;
  guardarSavMedir();
  let ruta = '';
  if (dirMedir && medicion.cuadro > 0) {
    const t = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    ruta = path.join(dirMedir, medicion.nombre.replace(/\.nes$/i, '') + '-' + t + '.bancos.gz');
    try { fs.mkdirSync(dirMedir, { recursive: true }); fs.writeFileSync(ruta, medicion.comprimido()); } catch (e) { ruta = ''; }
  }
  medicion.terminar(); medicion = null;
  $('b_juego').textContent = '';
  if (avisar) aviso('Medición terminada.' + (ruta ? ' Copia en la carpeta de datos: medir/' + path.basename(ruta) : ''));
  portada(); publicarEstado();
}
setInterval(guardarSavMedir, 10000);

// ------------------------------------------------------------------ menús (proceso principal)
function publicarEstado() {
  ipcRenderer.send('estado', { modo: A.modo, exp: A.exp, escala: A.escala, filtro: A.filtro, recorte: A.recorte, paleta: A.paleta,
    mute: A.mute, volumen: A.volumen, recientes: A.recientes, montada: !!disco, pausa, soloBios,
    real: A.real, realMhz: A.realMhz || 0, sd: A.sd || 'real', modelosInfo: textoModelos(), hayIrq: !!(n8.irqLog && n8.irqLog.length),
    midiendo: !!medicion, medirNombre: medicion ? medicion.nombre.replace(/\.nes$/i, '') + '.bancos.gz' : '' });
  $('b_modo').textContent = MODOS[A.modo] + (A.exp ? ' · sonido del cartucho' : '');
  $('pausado').hidden = !pausa;
}
ipcRenderer.on('accion', (e, acc, d) => {
  iniciarAudio(); if (actx && actx.state !== 'running') actx.resume();
  switch (acc) {
    case 'montar': terminarMedir(); if (fs.existsSync(d)) montar(d); else aviso('No encuentro ' + d, true); break;
    case 'medir': empezarMedir(d); break;
    case 'medirGuardar': guardarMedir(d); break;
    case 'medirFin': terminarMedir(true); break;
    case 'tarjeta': revisarTarjeta(false); break;
    case 'desmontar': desmontar(); break;
    case 'reset': case 'resetLargo':
      if (medicion) { medicion.reset(); pausa = false; publicarEstado(); break; }
      if (!disco && !soloBios) break;
      if (!n8.on && n8.sinMapper !== null) n8.on = true;
      if (n8.on) { n8.reset(acc === 'resetLargo'); ocultarAviso(); pausa = false; publicarEstado(); }
      break;
    case 'soloBios': terminarMedir(); ponerSoloBios(!soloBios); break;
    case 'ciclo': if (medicion) { medicion.reset(); break; } cicloEncendido(); break;
    case 'pausa': pausa = !pausa; publicarEstado(); break;
    case 'bios': A.bios = d; guardarAjustes(); portada(); aviso('BIOS lista: ' + path.basename(d)); if (pendiente) { const r = pendiente; pendiente = ''; montar(r); } break;
    case 'paleta': A.paleta = 'pal'; A.paletaRuta = d; cargarPaleta(); guardarAjustes(); nuevo = true; break;
    case 'set':
      if (d.modo !== undefined) { cambiarModo(d.modo); break; }
      Object.assign(A, d);
      if (d.exp !== undefined) n8.setExp(A.exp);
      if (d.realMhz !== undefined) n8.realMhz = A.realMhz;
      if (d.sd !== undefined) n8.setSd(A.sd);
      if (d.real !== undefined || d.modelos !== undefined) { guardarAjustes(); cargarModelos(true); break; }
      if (d.paleta === 'nes') cargarPaleta();
      if (d.escala !== undefined || d.recorte !== undefined) pedirTamano();
      ajustarAudio(); ajustarVista(); guardarAjustes(); nuevo = true;
      break;
    case 'recargarModelos': cargarModelos(true); break;
    case 'irqCsv': {
      const filas = ['irq,ciclo_cpu,cuadro,linea,punto'].concat((n8.irqLog || []).map(r => r.join(',')));
      try { fs.writeFileSync(d, filas.join('\n') + '\n'); aviso(`Registro de IRQ guardado (${filas.length - 1} cambios): ${path.basename(d)}`); }
      catch (err) { aviso('No se pudo guardar: ' + err.message, true); }
      break;
    }
    case 'controles': jug = 0; pintarControles(); $('d_controles').showModal(); break;
    case 'ayuda': info(AYUDA()); break;
    case 'acerca': info(ACERCA()); break;
    case 'salir':
      ocupado = true;
      try { terminarMedir(); if (disco && !desmontar(true)) { ocupado = false; break; } } catch (err) { console.error(err); }
      guardarAjustes();
      ipcRenderer.send('cerrar');
      break;
  }
});

// ------------------------------------------------------------------ inicio
iniciarAudio(); cargarPaleta(); ajustarAudio(); portada(); publicarEstado(); ajustarVista(); pedirTamano();
cargarModelos(false);
ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 256, 240);
if (process.env.EMUDRIVE_BIOS) { A.bios = process.env.EMUDRIVE_BIOS; portada(); }
if (process.env.EMUDRIVE_IMG) montar(process.env.EMUDRIVE_IMG);
requestAnimationFrame(bucle);
window.EmuDrive = { n8, A, montar, desmontar };      // para pruebas
