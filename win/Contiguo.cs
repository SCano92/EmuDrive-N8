// Contiguo.cs — revisar y juntar (desfragmentar) los archivos de la microSD que el cartucho necesita seguidos:
// EDFC\OS.BIN, EDFC\OSX.BIN, EDFC\MAPS\*.RBF y EDFC\STATES\*. La BIOS y el OS los leen de un tirón (una lectura múltiple desde el primer
// clúster); si están en trozos, al FPGA le llegan datos de otros archivos («RBF fragmentado en la SD»).
//
// Usa la desfragmentación que trae Windows (FSCTL_GET_RETRIEVAL_POINTERS, FSCTL_GET_VOLUME_BITMAP y
// FSCTL_MOVE_FILE): es el propio sistema de archivos el que copia los clústeres y cambia la FAT, como el
// desfragmentador de Windows o Contig. Revisar no pide permisos; juntar necesita abrir el volumen, que pide ser
// administrador. Solo mueve los archivos que estén en trozos, y solo a un hueco libre en el que quepan enteros.
//
// La compila PowerShell al vuelo (Add-Type, contiguo.ps1). GPL-3.0-or-later.

using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class Contiguo
{
    // ---------------------------------------------------------------- lógica (sin Windows: se prueba aparte)

    public class Tramo { public long Vcn, Lcn, N; }

    // Trozos de verdad: dos tramos seguidos en la tarjeta (Lcn + N = Lcn del siguiente) cuentan como uno.
    public static int Trozos(List<Tramo> t)
    {
        int k = 0;
        for (int i = 0; i < t.Count; i++)
            if (i == 0 || t[i].Lcn != t[i - 1].Lcn + t[i - 1].N) k++;
        return k;
    }

    public static long Clusteres(List<Tramo> t)
    {
        long n = 0;
        foreach (var x in t) n += x.N;
        return n;
    }

    // Primer hueco libre de n clústeres seguidos (bit a 0 en el mapa del volumen) o -1.
    public static long BuscarHueco(byte[] mapa, int ini, long total, long n)
    {
        long corrida = 0;
        for (long c = 0; c < total; c++)
        {
            bool usado = (mapa[ini + (int)(c >> 3)] & (1 << (int)(c & 7))) != 0;
            if (usado) { corrida = 0; continue; }
            if (++corrida == n) return c - n + 1;
        }
        return -1;
    }

    // ---------------------------------------------------------------- Windows

    const uint GENERIC_READ = 0x80000000;
    const uint COMPARTIR = 1 | 2 | 4;               // FILE_SHARE_READ | WRITE | DELETE
    const uint OPEN_EXISTING = 3;
    const uint FSCTL_GET_VOLUME_BITMAP = 0x0009006F;
    const uint FSCTL_GET_RETRIEVAL_POINTERS = 0x00090073;
    const uint FSCTL_MOVE_FILE = 0x00090074;
    const int ERROR_HANDLE_EOF = 38;
    const int ERROR_MORE_DATA = 234;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern SafeFileHandle CreateFileW(string nombre, uint acceso, uint compartir, IntPtr sa, uint disp,
                                             uint flags, IntPtr plantilla);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(SafeFileHandle h, uint codigo, byte[] ent, int tEnt, byte[] sal, int tSal,
                                       out int devuelto, IntPtr ov);

    static SafeFileHandle Abrir(string ruta)
    {
        var h = CreateFileW(ruta, GENERIC_READ, COMPARTIR, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
        if (h.IsInvalid) throw new IOException("no se pudo abrir " + ruta + " (error " + Marshal.GetLastWin32Error() + ")");
        return h;
    }

    // Los tramos del archivo: (VCN, LCN, clústeres).
    static List<Tramo> Tramos(SafeFileHandle f)
    {
        var l = new List<Tramo>();
        long vcn = 0;
        byte[] sal = new byte[16 + 16 * 256];
        while (true)
        {
            int dev;
            bool ok = DeviceIoControl(f, FSCTL_GET_RETRIEVAL_POINTERS, BitConverter.GetBytes(vcn), 8, sal, sal.Length, out dev, IntPtr.Zero);
            int err = ok ? 0 : Marshal.GetLastWin32Error();
            if (!ok && err == ERROR_HANDLE_EOF) break;                  // archivo vacío
            if (!ok && err != ERROR_MORE_DATA) throw new IOException("no se pudieron leer sus clústeres (error " + err + ")");
            int n = BitConverter.ToInt32(sal, 0);
            long ini = BitConverter.ToInt64(sal, 8);
            for (int i = 0; i < n; i++)
            {
                long sig = BitConverter.ToInt64(sal, 16 + i * 16);
                long lcn = BitConverter.ToInt64(sal, 24 + i * 16);
                l.Add(new Tramo { Vcn = ini, Lcn = lcn, N = sig - ini });
                ini = sig;
            }
            if (ok || n == 0) break;
            vcn = ini;
        }
        return l;
    }

    // Mapa de clústeres usados del volumen (un bit por clúster desde el 0). Devuelve el búfer; los bits empiezan en 16.
    static byte[] Mapa(SafeFileHandle vol, out long total)
    {
        byte[] sal = new byte[16 + 65536];
        for (int intento = 0; intento < 3; intento++)
        {
            int dev;
            bool ok = DeviceIoControl(vol, FSCTL_GET_VOLUME_BITMAP, BitConverter.GetBytes(0L), 8, sal, sal.Length, out dev, IntPtr.Zero);
            int err = ok ? 0 : Marshal.GetLastWin32Error();
            total = BitConverter.ToInt64(sal, 8);
            if (ok) return sal;
            if (err != ERROR_MORE_DATA) throw new IOException("no se pudo leer el mapa de la tarjeta (error " + err + ")");
            sal = new byte[16 + (int)((total + 7) / 8) + 4096];
        }
        throw new IOException("el mapa de la tarjeta cambia mientras se lee");
    }

    static void Mover(SafeFileHandle vol, SafeFileHandle f, long vcn, long lcn, long n)
    {
        byte[] ent = new byte[32];                                       // MOVE_FILE_DATA
        long h = f.DangerousGetHandle().ToInt64();
        if (IntPtr.Size == 8) Array.Copy(BitConverter.GetBytes(h), 0, ent, 0, 8);
        else Array.Copy(BitConverter.GetBytes((int)h), 0, ent, 0, 4);
        Array.Copy(BitConverter.GetBytes(vcn), 0, ent, 8, 8);
        Array.Copy(BitConverter.GetBytes(lcn), 0, ent, 16, 8);
        Array.Copy(BitConverter.GetBytes((int)n), 0, ent, 24, 4);
        int dev;
        if (!DeviceIoControl(vol, FSCTL_MOVE_FILE, ent, ent.Length, null, 0, out dev, IntPtr.Zero))
            throw new IOException("Windows no pudo mover los clústeres (error " + Marshal.GetLastWin32Error() + ")");
    }

    // ---------------------------------------------------------------- lo que llama contiguo.ps1

    static List<string> Archivos(string raiz)
    {
        var l = new List<string>();
        string os = Path.Combine(raiz, "EDFC", "OS.BIN");
        if (File.Exists(os)) l.Add(os);
        // OpenFirmware 1.3.0.59: las ranuras de overlays de más (multijuego, COOLBOY); el OS exige que esté seguido.
        string osx = Path.Combine(raiz, "EDFC", "OSX.BIN");
        if (File.Exists(osx)) l.Add(osx);
        string maps = Path.Combine(raiz, "EDFC", "MAPS");
        if (Directory.Exists(maps))
        {
            var rbf = new List<string>();
            foreach (var a in Directory.GetFiles(maps))
                if (a.EndsWith(".RBF", StringComparison.OrdinalIgnoreCase)) rbf.Add(a);
            rbf.Sort(StringComparer.OrdinalIgnoreCase);
            l.AddRange(rbf);
        }
        // Los save states (EDFC\STATES): el OS los crea seguidos, pero copiados desde el PC pueden quedar en trozos.
        string st = Path.Combine(raiz, "EDFC", "STATES");
        if (Directory.Exists(st))
        {
            var ss = new List<string>(Directory.GetFiles(st));
            ss.Sort(StringComparer.OrdinalIgnoreCase);
            l.AddRange(ss);
        }
        return l;
    }

    static string Js(string s)
    {
        var b = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < ' ') b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }

    static string Linea(string raiz, string archivo, long bytes, int antes, int despues, string estado)
    {
        string rel = archivo.Substring(raiz.TrimEnd('\\').Length).TrimStart('\\');
        return "{\"archivo\":" + Js(rel) + ",\"bytes\":" + bytes + ",\"trozos\":" + antes +
               ",\"despues\":" + despues + ",\"estado\":" + Js(estado) + "}";
    }

    static string Comprobar(string raiz)
    {
        var d = new DriveInfo(Path.GetPathRoot(raiz));
        if (d.DriveFormat != "FAT32") return "{\"error\":" + Js("La unidad " + d.Name + " es " + d.DriveFormat + ", no FAT32: el cartucho no la lee.") + "}";
        if (!Directory.Exists(Path.Combine(raiz, "EDFC"))) return "{\"error\":" + Js("En " + raiz + " no hay carpeta EDFC.") + "}";
        return null;
    }

    // Solo mira: cuántos trozos tiene cada archivo. No necesita permisos.
    public static string Revisar(string raiz)
    {
        string e = Comprobar(raiz);
        if (e != null) return e;
        var l = new List<string>();
        foreach (var a in Archivos(raiz))
        {
            try
            {
                using (var f = Abrir(a))
                {
                    int k = Trozos(Tramos(f));
                    l.Add(Linea(raiz, a, new FileInfo(a).Length, k, k, k <= 1 ? "bien" : "trozos"));
                }
            }
            catch (Exception x) { l.Add(Linea(raiz, a, 0, 0, 0, "error: " + x.Message)); }
        }
        return "{\"archivos\":[" + string.Join(",", l.ToArray()) + "]}";
    }

    // Junta los que estén en trozos. Necesita ser administrador (abre el volumen).
    public static string Juntar(string raiz)
    {
        string e = Comprobar(raiz);
        if (e != null) return e;
        var l = new List<string>();
        string unidad = Path.GetPathRoot(raiz).TrimEnd('\\');            // "E:"
        using (var vol = Abrir(@"\\.\" + unidad))
        {
            foreach (var a in Archivos(raiz))
            {
                long bytes = new FileInfo(a).Length;
                try
                {
                    using (var f = Abrir(a))
                    {
                        var t = Tramos(f);
                        int antes = Trozos(t);
                        if (antes <= 1) { l.Add(Linea(raiz, a, bytes, antes, antes, "bien")); continue; }
                        long n = Clusteres(t), total;
                        byte[] mapa = Mapa(vol, out total);
                        long dest = BuscarHueco(mapa, 16, total, n);
                        if (dest < 0) { l.Add(Linea(raiz, a, bytes, antes, antes, "sin_hueco")); continue; }
                        try { Mover(vol, f, 0, dest, n); }
                        catch (IOException)
                        {
                            foreach (var x in t) Mover(vol, f, x.Vcn, dest + x.Vcn, x.N);   // tramo a tramo
                        }
                        int despues = Trozos(Tramos(f));
                        l.Add(Linea(raiz, a, bytes, antes, despues, despues <= 1 ? "junto" : "trozos"));
                    }
                }
                catch (Exception x) { l.Add(Linea(raiz, a, bytes, 0, 0, "error: " + x.Message)); }
            }
        }
        return "{\"archivos\":[" + string.Join(",", l.ToArray()) + "]}";
    }
}
