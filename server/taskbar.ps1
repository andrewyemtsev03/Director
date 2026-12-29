# Gives Director's window its own name and icon on the Windows taskbar.
# A browser window without an address bar only hands Windows a tiny picture, which then gets stretched and looks blurry.
# Reads DIRECTOR_PROFILE (the browser profile only Director uses), DIRECTOR_ICON and DIRECTOR_START.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class DirectorTaskbar {
  [StructLayout(LayoutKind.Sequential)] public struct Key { public Guid Set; public uint Id; }
  [StructLayout(LayoutKind.Sequential)] public struct Value { public ushort Type; public ushort A, B, C; public IntPtr Data; public IntPtr More; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IStore {
    [PreserveSig] int GetCount(out uint n);
    [PreserveSig] int GetAt(uint i, out Key key);
    [PreserveSig] int GetValue(ref Key key, out Value value);
    [PreserveSig] int SetValue(ref Key key, ref Value value);
    [PreserveSig] int Commit();
  }
  delegate bool Each(IntPtr window, IntPtr extra);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr extra);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr window, ref Guid kind, [MarshalAs(UnmanagedType.Interface)] out IStore store);
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref Value value);

  public static IntPtr[] Windows(uint[] processes) {
    List<IntPtr> found = new List<IntPtr>();
    EnumWindows(delegate(IntPtr w, IntPtr x) {
      uint p; GetWindowThreadProcessId(w, out p);
      StringBuilder name = new StringBuilder(64); GetClassName(w, name, 64);
      if (IsWindowVisible(w) && Array.IndexOf(processes, p) >= 0 && name.ToString() == "Chrome_WidgetWin_1") found.Add(w);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  static void Set(IStore store, uint id, string text) {
    Key key = new Key(); key.Set = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"); key.Id = id;
    Value value = new Value(); value.Type = 31; value.Data = Marshal.StringToCoTaskMemUni(text);
    int r = store.SetValue(ref key, ref value); PropVariantClear(ref value);
    if (r < 0) Marshal.ThrowExceptionForHR(r);
  }
  public static void Name(IntPtr window, string command, string icon) {
    Guid kind = typeof(IStore).GUID; IStore store;
    int r = SHGetPropertyStoreForWindow(window, ref kind, out store); if (r < 0) Marshal.ThrowExceptionForHR(r);
    try { Set(store, 2, command); Set(store, 3, icon); Set(store, 4, "Director AI"); Set(store, 5, "Director.App"); } // the name last: that is when the taskbar looks
    finally { Marshal.ReleaseComObject(store); }
  }
}
'@
$start = '"{0}" /c ""{1}""' -f $env:ComSpec, $env:DIRECTOR_START
for ($i = 0; $i -lt 20; $i++) {
  $ids = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:DIRECTOR_PROFILE) -and -not $_.CommandLine.Contains('--type=') } | ForEach-Object { [uint32]$_.ProcessId })
  if ($ids.Count) {
    $all = [DirectorTaskbar]::Windows([uint32[]]$ids)
    if ($all.Count) { foreach ($w in $all) { [DirectorTaskbar]::Name($w, $start, $env:DIRECTOR_ICON + ',0') }; "named $($all.Count)"; exit 0 }
  }
  Start-Sleep -Milliseconds 700
}
'no window'
