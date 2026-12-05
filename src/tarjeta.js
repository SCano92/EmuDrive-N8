// tarjeta.js — (proceso principal, solo Windows) revisar y juntar los archivos de la microSD que el cartucho lee de
// un tirón: EDFC/OS.BIN y EDFC/MAPS/*.RBF. Lo hace win/Contiguo.cs (la desfragmentación de Windows) a través de
// PowerShell; juntar se ejecuta como administrador (Windows lo pregunta). GPL-3.0-or-later.
const { execFile } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

function preparar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emudrive-'));
  for (const f of ['Contiguo.cs', 'contiguo.ps1'])
    fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(__dirname, '..', 'win', f)));
  return dir;
}

// modo: 'revisar' | 'juntar'; letra: la unidad ('E'). Devuelve { archivos: [...] } o { error }.
function correr(modo, letra) {
  if (process.platform !== 'win32') return Promise.resolve({ error: 'Solo funciona en Windows.' });
  if (!/^[A-Za-z]$/.test(letra || '')) return Promise.resolve({ error: 'Unidad no válida.' });
  const dir = preparar(), sal = path.join(dir, 'resultado.json');
  const base = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'contiguo.ps1'),
                '-Modo', modo === 'juntar' ? 'juntar' : 'revisar', '-Unidad', letra, '-Salida', sal];
  let args = base;
  if (modo === 'juntar') {
    // Start-Process -Verb RunAs: Windows pide el permiso de administrador. Cada argumento va entre comillas dobles
    // (rutas con espacios) dentro de una cadena de PowerShell entre comillas simples.
    const lista = base.map(a => "'" + ('"' + a + '"').replace(/'/g, "''") + "'").join(',');
    const cmd = `$p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList ${lista}; exit $p.ExitCode`;
    args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(cmd, 'utf16le').toString('base64')];
  }
  return new Promise(res => {
    execFile('powershell.exe', args, { windowsHide: true, timeout: 300000 }, (err, so, se) => {
      let r;
      try { r = JSON.parse(fs.readFileSync(sal, 'utf8').replace(/^﻿/, '')); }
      catch (e) {
        r = { error: modo === 'juntar' ? 'No se hizo nada: hace falta aceptar el permiso de administrador.'
                                       : 'No se pudo revisar la tarjeta: ' + String(se || (err && err.message) || e.message).trim() };
      }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
      res(r);
    });
  });
}

module.exports = { correr };
