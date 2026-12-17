using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class ServerUpdate {
    internal const string ReleaseUrl="https://github.com/Slfinside/bathjun/releases";
    internal const int StableRevision=65535;
    internal static string InstallRoot {get{return Directory.GetParent(AppDomain.CurrentDomain.BaseDirectory.TrimEnd(new[]{Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar})).FullName;}}
    internal static string VersionAt(string root){var package=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"app","package.json")));return Convert.ToString(package["version"]);}
    internal static Version ParseVersion(string value) {
        var match=Regex.Match(value??"","^(\\d+)\\.(\\d+)\\.(\\d+)(?:-(rc|beta)(?:\\.?([0-9]+))?)?$");
        int major,minor,patch,revision=StableRevision,number=1;
        if(!match.Success||!int.TryParse(match.Groups[1].Value,out major)||!int.TryParse(match.Groups[2].Value,out minor)||!int.TryParse(match.Groups[3].Value,out patch)||major>65535||minor>65535||patch>65535)throw new InvalidDataException("バージョンを確認できませんでした。");
        string phase=match.Groups[4].Value;
        if(phase.Length>0){
            if((phase=="beta"&&!match.Groups[5].Success)||(match.Groups[5].Success&&!int.TryParse(match.Groups[5].Value,out number))||number<1||number>(phase=="beta"?32767:32766))throw new InvalidDataException("プレビュー版の番号を確認できませんでした。");
            revision=phase=="beta"?number:32768+number;
        }
        return new Version(major,minor,patch,revision);
    }
    internal static string Hash(string path){using(var algorithm=SHA256.Create())using(var stream=File.OpenRead(path))return BitConverter.ToString(algorithm.ComputeHash(stream)).Replace("-","").ToLowerInvariant();}
    internal static Version ValidateInstaller(string path,Version current) {
        var info=FileVersionInfo.GetVersionInfo(path);Version candidate;
        bool recognized=(info.ProductName=="ふろじゅん"&&info.FileDescription=="ふろじゅん Windows x64 インストーラー") ||
            (info.ProductName=="ふろきゅ～"&&info.FileDescription=="ふろきゅ～ Windows x64 インストーラー");
        if(!recognized || !Version.TryParse(info.FileVersion,out candidate))throw new InvalidDataException("ふろじゅんのWindowsインストーラーを選んでください。");
        if(candidate<=current)throw new InvalidDataException("現在より新しいバージョンのインストーラーを選んでください。");
        string checksum=path+".sha256";
        if(File.Exists(checksum)) {
            string expected=File.ReadAllText(checksum).Trim().Split(new[]{' ','\t','\r','\n'},StringSplitOptions.RemoveEmptyEntries)[0];
            if(!Regex.IsMatch(expected,"^[a-fA-F0-9]{64}$")||!string.Equals(expected,Hash(path),StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("SHA-256が一致しません。インストーラーとチェックサムを同じReleaseから取得し直してください。");
        }
        return candidate;
    }
    internal static Process Stage(string installer,string root,int serverPid,bool publicMode) {
        string folder=Path.Combine(Path.GetTempPath(),"Bathjun-Update-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(folder);
        string staged=Path.Combine(folder,Path.GetExtension(installer).Equals(".zip",StringComparison.OrdinalIgnoreCase)?"Bathjun-Portable-x64.zip":"Bathjun-Setup-x64.exe"),helper=Path.Combine(folder,"Bathjun-Update.exe");
        try {
            File.Copy(installer,staged);string digest=Hash(staged);
            if(digest!=Hash(installer))throw new IOException("インストーラーのコピーを確認できませんでした。");
            File.Copy(Application.ExecutablePath,helper);
            File.Copy(Application.ExecutablePath+".config",helper+".config");
            // No shell: every helper argument is quoted independently.
            var process=Process.Start(new ProcessStartInfo(helper,"--apply-update "+Quote(staged)+" "+Quote(root)+" "+Process.GetCurrentProcess().Id+" "+serverPid+" "+(publicMode?"public":"local")+" "+digest){UseShellExecute=false});
            try{WaitForReady(process,staged+".ready",45000);return process;}
            catch{try{process.Kill();}catch{}process.Dispose();throw;}
        }catch{try{Directory.Delete(folder,true);}catch{}throw;}
    }
    // The running server keeps its power request until the helper confirms ownership.
    internal static void WaitForReady(Process helper,string marker,int timeout){
        var watch=Stopwatch.StartNew();
        while(!File.Exists(marker)){
            if(helper.HasExited||watch.ElapsedMilliseconds>=timeout)throw new IOException("更新用のスリープ防止を確認できませんでした。サーバーは継続しています。");
            Thread.Sleep(50);
        }
        if(helper.HasExited)throw new IOException("更新プログラムが終了したため、サーバーを継続します。");
    }
    internal static void WaitForRestart(Func<bool> ready,Action<int> delay){
        for(int attempt=0;attempt<120;attempt++){
            if(ready()){delay(1000);return;}
            delay(500);
        }
        throw new IOException("更新は完了しましたが、サーバーの再起動とスリープ防止を確認できませんでした。管理画面で状態を確認してください。");
    }
    internal static bool RestartProtected(string value){
        try{var reply=new JavaScriptSerializer().Deserialize<Reply>(value);return reply!=null&&reply.ok&&reply.state!=null&&reply.state.phase=="ready"&&reply.state.serverPowerHeld;}catch{return false;}
    }
    static bool ServerReady(){
        try{
            string directory=Environment.GetEnvironmentVariable("BATHJUN_DATA_DIR")??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"BathjunData");
            var locator=new JavaScriptSerializer().Deserialize<Dictionary<string,string>>(File.ReadAllText(Path.Combine(directory,"panel.json")));
            string name,token;if(!locator.TryGetValue("name",out name)||!locator.TryGetValue("token",out token)||!Regex.IsMatch(name,"^Bathjun-[a-f0-9]{32}$")||!Regex.IsMatch(token,"^[a-f0-9]{64}$"))return false;
            using(var pipe=new System.IO.Pipes.NamedPipeClientStream(".",name,System.IO.Pipes.PipeDirection.InOut,System.IO.Pipes.PipeOptions.Asynchronous)){
                pipe.Connect(300);
                using(var writer=new StreamWriter(pipe,new System.Text.UTF8Encoding(false),4096,true))using(var reader=new StreamReader(pipe,System.Text.Encoding.UTF8,false,4096,true)){
                    writer.WriteLine(new JavaScriptSerializer().Serialize(new{token=token,command="status",id="update-ready"}));writer.Flush();
                    var response=reader.ReadLineAsync();return response.Wait(300)&&RestartProtected(response.Result);
                }
            }
        }catch{return false;}
    }
    static string Quote(string value){return "\""+value.Replace("\"","")+"\"";}
    static void Wait(int id){try{using(var process=Process.GetProcessById(id)){if(!process.WaitForExit(60000))throw new TimeoutException("サーバーの終了を確認できませんでした。管理画面から停止して、もう一度更新してください。");}}catch(ArgumentException){}}
    internal static void Run(string[] args) {
        if(args.Length!=7)return;
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        using(var form=new Form{Text="ふろじゅん — 更新",ClientSize=new Size(490,170),StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false}) {
            form.AutoScaleDimensions=new SizeF(96,96);form.AutoScaleMode=AutoScaleMode.Dpi;
            var label=new Label{Text="サーバーの終了を待っています…",Dock=DockStyle.Fill,Padding=new Padding(20),Font=new Font("Yu Gothic UI",11)};form.Controls.Add(label);bool busy=true;
            form.FormClosing+=delegate(object sender,FormClosingEventArgs e){if(busy)e.Cancel=true;};
            form.Shown+=delegate{var work=new Thread(delegate(){
                using(var power=new PowerLease())try {
                    int panelId,serverId;if(!int.TryParse(args[3],out panelId)||!int.TryParse(args[4],out serverId)||panelId<=0||serverId<=0)throw new InvalidDataException("更新情報を確認できませんでした。");
                    string root=Path.GetFullPath(args[2]);
                    bool portable=Path.GetExtension(args[1]).Equals(".zip",StringComparison.OrdinalIgnoreCase);
                    if((!portable&&!File.Exists(Path.Combine(root,"Uninstall.exe"))) || !File.Exists(Path.Combine(root,"app","package.json")))throw new InvalidDataException("インストール先を確認できませんでした。");
                    if(portable){if(File.Exists(Path.Combine(root,"Uninstall.exe")))throw new InvalidDataException("インストール版にはインストーラーを使ってください。");AutomaticUpdate.ValidatePortable(args[1],ParseVersion(VersionAt(root)));}
                    else ValidateInstaller(args[1],ParseVersion(VersionAt(root)));
                    if(Hash(args[1])!=args[6])throw new InvalidDataException("更新ファイルが変更されています。");
                    string previousVersion=VersionAt(root);
                    if(!power.Acquire())throw new IOException("更新中のスリープ防止を有効にできませんでした。");
                    File.WriteAllText(args[1]+".ready","power-held");
                    Wait(serverId);Wait(panelId);
                    if(Hash(args[1])!=args[6])throw new InvalidDataException("更新ファイルが変更されています。");
                    form.BeginInvoke((MethodInvoker)delegate{label.Text="更新しています。予約データは残ります。\n完了するとサーバーを再起動します。";});
                    // NSIS requires /D last, without quotes even for paths with spaces.
                    if(portable)AutomaticUpdate.ApplyPortable(args[1],root);
                    else using(var install=Process.Start(new ProcessStartInfo(args[1],"/S /BATHJUN_NO_LAUNCH /D="+root){UseShellExecute=true})) {
                        if(!install.WaitForExit(300000))throw new TimeoutException("更新完了を確認できませんでした。インストーラーが終了したか確認してください。");
                        if(install.ExitCode!=0)throw new IOException("更新に失敗しました（終了コード "+install.ExitCode+"）。保存したインストーラーを手動で実行してください。");
                    }
                    File.WriteAllText(Path.Combine(root,"installed-update.json"),new JavaScriptSerializer().Serialize(new{version=VersionAt(root),previousVersion=previousVersion}));
                    string script=Path.Combine(root,!portable&&args[5]=="public"?"start-public.cmd":"start-local.cmd");
                    Process.Start(new ProcessStartInfo(script,"--installed-update"){UseShellExecute=true,WorkingDirectory=root});
                    form.BeginInvoke((MethodInvoker)delegate{label.Text="サーバーの再起動を確認しています…";});
                    WaitForRestart(ServerReady,Thread.Sleep);
                    form.BeginInvoke((MethodInvoker)delegate{busy=false;form.Close();});
                }catch(Exception error){form.BeginInvoke((MethodInvoker)delegate{busy=false;label.Text="更新を完了できませんでした。\n"+error.Message;});}
                // Keep the staged installer on failure for manual recovery. Temp files
                // are in a unique directory and can be removed after the update.
            });work.IsBackground=true;work.Start();};
            Application.Run(form);
        }
    }
}
