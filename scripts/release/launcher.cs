using System;
using System.IO;
using System.Diagnostics;

class Launcher {
    [STAThread]
    static void Main() {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string data = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        if (Directory.Exists(Path.Combine(data, "amdm")) && !Directory.Exists(Path.Combine(data, "AMDM Preview"))) {
            using (var helper = Process.Start(Path.Combine(root, "legacy", "electron.exe"))) {
                helper.WaitForExit();
                if (helper.ExitCode != 0) return;
            }
        }
        Process.Start(Path.Combine(root, "desktop", "AMDM.exe"));
    }
}
