#!/usr/bin/env python3
"""construir.py — modelos del modo «mapper real» de EmuDrive N8 (Verilog del OpenFirmware -> Verilator -> WebAssembly).

Cada modelo es el n8_top.v del OpenFirmware (con su interfaz del OS, el selector, las máscaras y las 4 pantallas)
pasado por Verilator y compilado con Emscripten a un solo archivo .js (con el .wasm dentro) que EmuDrive carga al
vuelo. No hace falta recompilar EmuDrive para probar un cambio del Verilog: se genera el modelo y se recarga.

  python3 real/construir.py --of RUTA_DEL_OPENFIRMWARE --mapper 4            # solo la instancia del mapper 4
  python3 real/construir.py --of RUTA --mapper 0 --mapper 1 --mapper 4        # varios
  python3 real/construir.py --of RUTA --rbf 101                              # el RBF 101 entero (mucho más lento)

Por mapper es mucho más rápido (las otras instancias se quitan con tools/n8sim/simtop.py, como el banco de
pruebas del OpenFirmware); por RBF es exactamente lo que lleva ese .RBF, con todos sus mappers a la vez.

Deja en --salida (por defecto ./modelos) NOMBRE.js y NOMBRE.json (mapper o RBF, commit del OpenFirmware, huella del
RTL, si el mapper usa clk). Si el RTL no cambió y el modelo ya existe, no lo vuelve a construir.
Necesita python3, verilator (5.x) y em++ (Emscripten) en el PATH (o --verilator / --emcc). Ver real/LEEME.md.
"""
import argparse
import datetime
import hashlib
import importlib.util
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

AQUI = pathlib.Path(__file__).resolve().parent
VERSION_PUENTE = 1        # cambia si cambia puente.cpp o la forma del modelo (fuerza reconstruir)

FUNCIONES = ["_n8_api_version", "_n8_create", "_n8_destroy", "_n8_eval", "_n8_tick",
             "_n8r_offset", "_n8r_pins_size", "_n8r_pins_new", "_malloc", "_free"]


def cargar(ruta, nombre):
    spec = importlib.util.spec_from_file_location(nombre, ruta)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def ejecutar(cmd, cwd=None):
    r = subprocess.run(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if r.returncode:
        print(r.stdout[-4000:])
        sys.exit(f"falló: {' '.join(str(c) for c in cmd[:3])} …")
    return r.stdout


def usa_clk(rtl, top_text, bus):
    """Como `difftest.py --clk-auto` del OpenFirmware: 50 MHz si la instancia usa clk (filtro de A12, latches,
    sonido) o conduce el bus de la CPU; si no, 25 MHz basta (clk solo mueve la vigilancia de M2 del OS y el DAC)."""
    inst = re.compile(r"`(N8_MAPPER\w*)\((\w+),\s*\w+,\s*" + re.escape(bus) + r"\b")
    for linea in top_text.splitlines():
        m = inst.search(linea)
        if not m:
            continue
        macro, modulo = m.groups()
        src = ""
        for f in rtl.glob("*.v"):
            t = f.read_text(errors="replace")
            if re.search(r"\bmodule\s+" + re.escape(modulo) + r"\b", t):
                src = t
                break
        clk = "posedge clk" in src or "a12_filter" in src or "snd_5b" in src
        return modulo, bool(clk or macro in ("N8_MAPPER_D", "N8_MAPPER_XD", "N8_MAPPER_DS", "N8_MAPPER_XDP",
                                             "N8_MAPPER_M5"))
    return None, True


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--of", required=True, help="carpeta del OpenFirmware (con hdl/rtl y tools/n8sim)")
    ap.add_argument("--mapper", type=int, action="append", default=[], help="número de mapper (se puede repetir)")
    ap.add_argument("--rbf", type=int, action="append", default=[], help="número de RBF entero (100-109, 254; 107, 108 y 109: el reproductor NSF)")
    ap.add_argument("--salida", default=str(AQUI.parent / "modelos"))
    ap.add_argument("--verilator", default="verilator")
    ap.add_argument("--emcc", default="em++", help="compilador C++ de Emscripten (em++)")
    ap.add_argument("--forzar", action="store_true", help="reconstruir aunque ya exista")
    a = ap.parse_args()
    if not a.mapper and not a.rbf:
        ap.error("falta --mapper o --rbf")

    of = pathlib.Path(a.of).resolve()
    rtl = of / "hdl" / "rtl"
    n8sim = of / "tools" / "n8sim"
    for p in (rtl / "n8_top.v", n8sim / "n8_sim_top.v", n8sim / "n8model.cpp", n8sim / "simtop.py"):
        if not p.exists():
            sys.exit(f"no encuentro {p}: ¿es la carpeta del OpenFirmware?")
    for prog in (a.verilator, a.emcc):
        if not shutil.which(prog):
            sys.exit(f"no encuentro {prog} en el PATH (ver real/LEEME.md)")
    vroot = ejecutar([a.verilator, "--getenv", "VERILATOR_ROOT"]).strip().splitlines()[-1]
    vinc = pathlib.Path(vroot) / "include"
    vver = ejecutar([a.verilator, "--version"]).strip()
    try:
        commit = subprocess.run(["git", "-C", str(of), "rev-parse", "--short", "HEAD"], stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True).stdout.strip() or "?"
        sucio = bool(subprocess.run(["git", "-C", str(of), "status", "--porcelain", "hdl/rtl"], stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, text=True).stdout.strip())
    except OSError:
        commit, sucio = "?", False

    simtop = cargar(n8sim / "simtop.py", "simtop")
    top_text = (rtl / "n8_top.v").read_text()
    tabla = simtop.mapper_table(top_text)
    rutas = {}
    gm = of / "hdl" / "tools" / "gen_maprout.py"
    if gm.exists():
        try:
            rutas = cargar(gm, "gen_maprout").routing(top_text)
        except Exception:
            rutas = {}

    otros = sorted(f for f in rtl.glob("*.v") if f.name != "n8_top.v")
    base = hashlib.sha256()
    for f in otros + [n8sim / "n8_sim_top.v", n8sim / "n8model.cpp", n8sim / "n8model.h", AQUI / "puente.cpp"]:
        base.update(f.name.encode() + b"\0" + f.read_bytes())
    base.update(f"{VERSION_PUENTE}|{vver}".encode())

    salida = pathlib.Path(a.salida).resolve()
    salida.mkdir(parents=True, exist_ok=True)
    trabajos = []
    for m in a.mapper:
        bus = tabla.get(m, "bus_000" if m == 0 else None)   # el NROM es el caso por defecto del selector
        if not bus:
            sys.exit(f"el mapper {m} no está en el selector de n8_top.v")
        trabajos.append(("m", m, bus))
    for r in a.rbf:
        trabajos.append(("r", r, None))

    for tipo, num, bus in trabajos:
        with tempfile.TemporaryDirectory(prefix="emudrive_modelo_") as tmp:
            tmp = pathlib.Path(tmp)
            defs = []
            if tipo == "m":
                top = tmp / "n8_top.v"
                top.write_text(simtop.generate(top_text, bus))
                modulo, clk = usa_clk(rtl, top_text, bus)
                info = {"tipo": "mapper", "mapper": num, "bus": bus, "modulo": modulo, "usa_clk": clk,
                        "rbf": rutas.get(num)}
                nombre = f"m{num:03d}"
            else:
                top = rtl / "n8_top.v"
                defs = [f"-DN8_RBF_{num}"]
                maps = sorted(m for m, r in rutas.items() if r == num)
                if num in (107, 108, 109):   # el reproductor NSF: no va en MAPROUT, lo elige el OS (108 VRC7, 109 FDS)
                    maps = [31]
                info = {"tipo": "rbf", "rbf": num, "mappers": maps, "usa_clk": True}
                if num in (107, 108, 109):
                    info["nsf"] = {108: "vrc7", 109: "fds"}.get(num, "107")
                nombre = f"rbf{num:03d}"
            h = base.copy()
            h.update(top.read_bytes() + " ".join(defs).encode())
            huella = h.hexdigest()[:10]
            js = salida / f"{nombre}-{huella}.js"
            if js.exists() and not a.forzar:
                print(f"{js.name}: ya existe (mismo RTL)")
                continue
            print(f"{js.name}: Verilator…", flush=True)
            obj = tmp / "obj"
            ejecutar([a.verilator, "--cc", "-O3", "--top-module", "n8_sim_top", "-Wno-fatal", "-Wno-lint",
                      "-Wno-style", *defs, "-Mdir", str(obj), str(n8sim / "n8_sim_top.v"), str(top),
                      *[str(f) for f in otros]])
            todo = obj / "todo.cpp"
            todo.write_text("".join(f'#include "{f.name}"\n' for f in sorted(obj.glob("Vn8_sim_top*.cpp"))))
            print(f"{js.name}: Emscripten…", flush=True)
            hilos = vinc / "verilated_threads.cpp"
            ejecutar([a.emcc, "-O3", "-std=c++17", "-faligned-new", "-include", "type_traits",
                      "-DVERILATOR=1", "-DVL_IGNORE_UNKNOWN_ARCH", "-DVM_COVERAGE=0", "-DVM_SC=0", "-DVM_TIMING=0", "-DVM_TRACE=0",
                      "-DVM_TRACE_FST=0", "-DVM_TRACE_VCD=0", "-DVM_TRACE_SAIF=0", "-DVM_VPI=0",
                      f"-I{obj}", f"-I{n8sim}", f"-I{vinc}", f"-I{vinc / 'vltstd'}",
                      str(todo), str(n8sim / "n8model.cpp"), str(AQUI / "puente.cpp"), str(vinc / "verilated.cpp"),
                      *([str(hilos)] if hilos.exists() else []),
                      "-sMODULARIZE=1", "-sEXPORT_NAME=N8Modelo", "-sSINGLE_FILE=1", "-sWASM_ASYNC_COMPILATION=0",
                      "-sENVIRONMENT=node", "-sALLOW_MEMORY_GROWTH=1", "-sINITIAL_MEMORY=33554432",
                      "-sEXIT_RUNTIME=0", "-sFILESYSTEM=0",
                      "-sEXPORTED_FUNCTIONS=" + ",".join(FUNCIONES),
                      "-sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU16",
                      "-o", str(js)])
            info.update({"api": 4, "puente": VERSION_PUENTE, "huella": huella,
                         "openfirmware": commit + ("+cambios" if sucio else ""), "verilator": vver,
                         "fecha": datetime.datetime.now().isoformat(timespec="seconds")})
            (salida / f"{nombre}-{huella}.json").write_text(json.dumps(info, indent=1, ensure_ascii=False))
            print(f"{js.name}: listo ({js.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
