using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public sealed class DashboardOverlap { public int memberId,start,end; }
public sealed class DashboardEntry { public DashboardOverlap[] overlaps; public int memberId,start,duration,automatic; public string name,kind,startsAt,endsAt,emoji,color,revision,completedAt,notBathedAt,day,ticket; public bool archived,unreserved; }
public sealed class DashboardMember { public int id; public string name,status,emoji,color; public bool deferred;public override string ToString(){return name;} }
public sealed class DashboardUntimedWish { public int memberId,duration; public string name; }
public sealed class DashboardReportDay {public string day;public int bathStart,bathEnd;public override string ToString(){return day+"分";}}
public sealed class UnreservedBathReport {public string day,note,requestId;public int memberId,start,duration;}
public sealed class DashboardData {
    public string day,now,phase,shareUrl; public int bathStart,bathEnd,reportMinutes=1;
    public bool bathSummaryEnabled,priorityBookings;
    public DashboardUntimedWish[] untimedWishes;public DashboardReportDay[] reportDays;
    public DashboardEntry[] pendingReports; public DashboardEntry current,next,afterNext; public DashboardEntry[] entries; public DashboardMember[] members; public string[] qr;
}
public sealed class DashboardPreferences {
    public bool fixedDetails; public int returnMinutes=1;
    static string FilePath {get{return Path.Combine(Environment.GetEnvironmentVariable("BATHJUN_DATA_DIR")??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"BathjunData"),"dashboard-display.json");}}
    public static DashboardPreferences Read(){try{var value=new JavaScriptSerializer().Deserialize<DashboardPreferences>(File.ReadAllText(FilePath));if(value!=null&&value.returnMinutes>=1&&value.returnMinutes<=60)return value;}catch{}return new DashboardPreferences();}
    public void Save(){if(returnMinutes<1||returnMinutes>60)throw new ArgumentOutOfRangeException("returnMinutes");string path=FilePath;Directory.CreateDirectory(Path.GetDirectoryName(path));string temp=path+".tmp";File.WriteAllText(temp,new JavaScriptSerializer().Serialize(this));if(File.Exists(path))File.Replace(temp,path,null);else File.Move(temp,path);}
}
// The schedule is local to the server PC and always uses Japan time.
public sealed class DisplayOffPeriod {
    public int start,end;
}
public sealed class DisplaySchedulePreferences {
    public bool enabled;
    public DisplayOffPeriod[] periods=new[]{new DisplayOffPeriod{start=480,end=900},new DisplayOffPeriod{start=120,end=240}};
    static string FilePath {get{return Path.Combine(Environment.GetEnvironmentVariable("BATHJUN_DATA_DIR")??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"BathjunData"),"display-schedule.json");}}
    public void Validate(){
        if(periods==null||periods.Length>8||(enabled&&periods.Length==0))throw new ArgumentException("消灯する時間帯を1〜8件設定してください。");
        foreach(var period in periods)if(period==null||period.start<0||period.start>=1440||period.end<0||period.end>=1440||period.start==period.end)throw new ArgumentException("開始と終了は異なる時刻を指定してください。");
    }
    public bool IsOffTime(DateTime utc){
        if(!enabled)return false;var japan=utc.ToUniversalTime().AddHours(9);int minute=japan.Hour*60+japan.Minute;
        foreach(var period in periods)if(period.start<period.end?minute>=period.start&&minute<period.end:minute>=period.start||minute<period.end)return true;
        return false;
    }
    public DateTime? NextOn(DateTime utc){
        if(!IsOffTime(utc))return null;
        var minute=new DateTime(utc.ToUniversalTime().Ticks/TimeSpan.TicksPerMinute*TimeSpan.TicksPerMinute,DateTimeKind.Utc);
        for(int i=1;i<=1440;i++){var candidate=minute.AddMinutes(i);if(!IsOffTime(candidate))return candidate;}
        return null;
    }
    public static DisplaySchedulePreferences Read(){try{var value=new JavaScriptSerializer().Deserialize<DisplaySchedulePreferences>(File.ReadAllText(FilePath));if(value!=null){value.Validate();return value;}}catch{}return new DisplaySchedulePreferences();}
    public void Save(){Validate();string path=FilePath;Directory.CreateDirectory(Path.GetDirectoryName(path));string temp=path+".tmp";File.WriteAllText(temp,new JavaScriptSerializer().Serialize(this));if(File.Exists(path))File.Replace(temp,path,null);else File.Move(temp,path);}
}
// Single native surface: no embedded browser or camera stream. All drawn content,
// including the QR quiet zone, moves periodically inside a safe margin.
internal sealed class DashboardForm : Form {
    public Action<DashboardEntry> Report,ReportNotBathed;
    public Action<UnreservedBathReport> ReportUnreserved;
    public Action<string> OpenBathSummary;
    readonly List<KeyValuePair<RectangleF,DashboardEntry>> missedAreas=new List<KeyValuePair<RectangleF,DashboardEntry>>(),scheduleReportAreas=new List<KeyValuePair<RectangleF,DashboardEntry>>();
    RectangleF pendingReportsArea,unreservedArea,weeklySummaryArea;
    readonly List<KeyValuePair<RectangleF,DashboardEntry>> reportAreas=new List<KeyValuePair<RectangleF,DashboardEntry>>();
    float paintScale,paintDx,paintDy;bool reportBusy;
    readonly Action request;
    readonly bool usePresence;
    readonly System.Windows.Forms.Timer clock=new System.Windows.Forms.Timer{Interval=1000};
    readonly System.Windows.Forms.Timer animation=new System.Windows.Forms.Timer{Interval=16};
    readonly Stopwatch elapsed=Stopwatch.StartNew();
    readonly HumanPresenceReader presence=new HumanPresenceReader();
    DashboardData data; double receivedAt; DateTime serverTime;
    readonly FontFamily dashboardTypeface;
    const byte JapaneseCharset=128;
    const int JapaneseLanguage=0x0411;
    readonly Dictionary<string,Font> textFonts=new Dictionary<string,Font>();
    bool disposed;
    double detailedUntil,transition,transitionFrom,transitionTarget,transitionStarted;
    DashboardPreferences preferences=new DashboardPreferences();
    bool Detailed { get { return preferences.fixedDetails||elapsed.Elapsed.TotalSeconds<detailedUntil; } }
    public void ApplyPreferences(DashboardPreferences value){preferences=value;detailedUntil=elapsed.Elapsed.TotalSeconds+value.returnMinutes*60;MoveTo(value.fixedDetails?1:0);if(!value.fixedDetails)detailedUntil=0;}
    void ShowDetails(){detailedUntil=elapsed.Elapsed.TotalSeconds+preferences.returnMinutes*60;MoveTo(1);Invalidate();}
    void MoveTo(double target){if(transitionTarget==target)return;transitionFrom=transition;transitionTarget=target;transitionStarted=elapsed.Elapsed.TotalSeconds;animation.Start();}
    void Animate(){double t=Math.Min(1,(elapsed.Elapsed.TotalSeconds-transitionStarted)/.42);double eased=t*t*(3-2*t);transition=transitionFrom+(transitionTarget-transitionFrom)*eased;if(t>=1)animation.Stop();Invalidate();}
    float Mix(float compact,float detailed){return compact+(detailed-compact)*(float)transition;}
    static RectangleF MixRect(RectangleF compact,RectangleF detailed,float t){return new RectangleF(compact.X+(detailed.X-compact.X)*t,compact.Y+(detailed.Y-compact.Y)*t,compact.Width+(detailed.Width-compact.Width)*t,compact.Height+(detailed.Height-compact.Height)*t);}
    void Reveal(Graphics g,RectangleF rect,Action draw){if(transition<=0)return;var state=g.Save();g.SetClip(new RectangleF(rect.X,rect.Y,rect.Width,rect.Height*(float)transition));draw();g.Restore(state);}
    bool displaySuppressed;
    public void SetDisplaySuppressed(bool value){displaySuppressed=value;if(value)animation.Stop();else Invalidate();}
    bool waiting; double requestedAt; string problem="";
    public DashboardForm(Action request,bool usePresence):this(request,usePresence,Typeface()) {}
    public DashboardForm(Action request,bool usePresence,FontFamily typeface) {
        this.request=request;this.usePresence=usePresence;dashboardTypeface=typeface;
        animation.Tick+=delegate{Animate();};
        AutoScaleDimensions=new SizeF(96,96);AutoScaleMode=AutoScaleMode.Dpi;
        Text="ふろじゅん";FormBorderStyle=FormBorderStyle.None;WindowState=FormWindowState.Maximized;
        BackColor=Background;ForeColor=Ink;DoubleBuffered=true;KeyPreview=true;
        Font=new Font(typeface,12,FontStyle.Regular,GraphicsUnit.Point,JapaneseCharset);
        KeyDown+=delegate(object sender,KeyEventArgs e){if(e.KeyCode==Keys.Escape||e.KeyCode==Keys.F11)Close();};
        // First tap always opens details; the return target only closes from details.
        MouseDown+=delegate(object sender,MouseEventArgs e){
            if(weeklySummaryArea.Contains(e.Location)){if(OpenBathSummary!=null)OpenBathSummary(null);return;}
            if(unreservedArea.Contains(e.Location)){if(!reportBusy)ChooseBathReport();return;}
            foreach(var area in missedAreas)if(area.Key.Contains(e.Location)){if(!reportBusy)ConfirmNotBathed(area.Value);return;}
            foreach(var area in reportAreas)if(area.Key.Contains(e.Location)){if(!reportBusy&&Report!=null){reportBusy=true;Report(area.Value);Invalidate();}return;}
            foreach(var area in scheduleReportAreas)if(area.Key.Contains(e.Location)){if(!reportBusy)ChooseReport(area.Value);return;}
            if(pendingReportsArea.Contains(e.Location)){if(!reportBusy)ChoosePendingReport();return;}
            if(Detailed&&returnArea.Contains(e.Location))Close();else ShowDetails();
        };
        Shown+=delegate{if(usePresence)presence.Start();Poll();clock.Start();};
        clock.Tick+=delegate{
            if(!waiting&&elapsed.Elapsed.TotalSeconds-requestedAt>=5)Poll();
            if(waiting&&elapsed.Elapsed.TotalSeconds-requestedAt>15){waiting=false;problem="更新が途絶えています";}
            if(!displaySuppressed){MoveTo(Detailed?1:0);Invalidate();}
        };

    }
    protected override void Dispose(bool disposing) {
        if(disposing&&!disposed){disposed=true;clock.Stop();clock.Dispose();animation.Stop();animation.Dispose();presence.Dispose();foreach(var font in textFonts.Values)font.Dispose();textFonts.Clear();foreach(var icon in emojiImages.Values)if(icon!=null)icon.Dispose();emojiImages.Clear();}
        base.Dispose(disposing);
    }
    Font TextFont(float size,bool bold) {
        size=(float)Math.Round(size*2)/2;
        string key=size.ToString(CultureInfo.InvariantCulture)+(bold?"b":"r");Font value;
        if(!textFonts.TryGetValue(key,out value)){value=new Font(dashboardTypeface,size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel,JapaneseCharset);textFonts.Add(key,value);}
        return value;
    }
    void Poll(){
        var saved=DashboardPreferences.Read();
        if(saved.fixedDetails!=preferences.fixedDetails||saved.returnMinutes!=preferences.returnMinutes)ApplyPreferences(saved);
        waiting=true;requestedAt=elapsed.Elapsed.TotalSeconds;request();
    }
    public void UpdateData(DashboardData value){data=value;serverTime=DateTime.Parse(value.now,CultureInfo.InvariantCulture,DateTimeStyles.AdjustToUniversal|DateTimeStyles.AssumeUniversal);receivedAt=elapsed.Elapsed.TotalSeconds;waiting=false;reportBusy=false;problem="";Invalidate();}
    public void Fail(string message){waiting=false;reportBusy=false;problem=message;Invalidate();}
    static string Time(int minute){return (minute>=2880?"翌々":minute>=1440?"翌":"")+(minute/60%24).ToString("00")+":"+(minute%60).ToString("00");}
    void Write(Graphics g,string text,float size,Color color,RectangleF rect,bool bold=false) {
        var font=TextFont(size,bold);
        using(var brush=new SolidBrush(color))
        using(var format=new StringFormat(StringFormatFlags.NoWrap,JapaneseLanguage){Trimming=StringTrimming.EllipsisCharacter})g.DrawString(text??"",font,brush,rect,format);
    }
    float FittedSize(Graphics g,string text,float preferred,float minimum,RectangleF rect,bool bold) {
        float size=preferred;
        while(size>minimum && g.MeasureString(text,TextFont(size,bold)).Width>rect.Width)size=Math.Max(minimum,size-.5f);
        return size;
    }
    void WriteFit(Graphics g,string text,float preferred,float minimum,Color color,RectangleF rect,bool bold) {
        Write(g,text,FittedSize(g,text,preferred,minimum,rect,bold),color,rect,bold);
    }
    static readonly Color Background=Color.FromArgb(24,29,23),Paper=Color.FromArgb(34,40,32),Line=Color.FromArgb(57,65,51),Ink=Color.FromArgb(211,217,201),Muted=Color.FromArgb(153,165,140),Green=Color.FromArgb(179,199,151),Orange=Color.FromArgb(215,151,104);
    RectangleF returnArea,peopleArea,scheduleArea;
    static System.Drawing.Text.PrivateFontCollection sharedFonts;
    static FontFamily sharedTypeface;
    static FontFamily Typeface() {
        if(sharedFonts==null) {
            var fonts=new System.Drawing.Text.PrivateFontCollection();
            try {
                string folder=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","app","public","fonts"));
                foreach(string style in new[]{"Regular","Bold"})fonts.AddFontFile(Path.Combine(folder,"NotoSansJP-"+style+".ttf"));
                FontFamily selected=null;
                foreach(var family in fonts.Families)if(family.Name=="Noto Sans JP"&&family.IsStyleAvailable(FontStyle.Regular)&&family.IsStyleAvailable(FontStyle.Bold)){selected=family;break;}
                if(selected==null)throw new InvalidOperationException("日本語フォントの通常・太字を読み込めませんでした。");
                sharedFonts=fonts;sharedTypeface=selected;
            }catch{fonts.Dispose();throw;}
        }
        return sharedTypeface;
    }
    static System.Drawing.Drawing2D.GraphicsPath Rounded(RectangleF r,float radius) {
        float diameter=Math.Min(radius*2,Math.Min(r.Width,r.Height));
        var path=new System.Drawing.Drawing2D.GraphicsPath();
        path.AddArc(r.X,r.Y,diameter,diameter,180,90);path.AddArc(r.Right-diameter,r.Y,diameter,diameter,270,90);
        path.AddArc(r.Right-diameter,r.Bottom-diameter,diameter,diameter,0,90);path.AddArc(r.X,r.Bottom-diameter,diameter,diameter,90,90);path.CloseFigure();return path;
    }
    void Box(Graphics g,RectangleF rect,Color fill,Color border,float radius=20,bool dashed=false,bool dotted=false) {
        using(var path=Rounded(rect,radius))using(var brush=new SolidBrush(fill))using(var pen=new Pen(border,1)) {
            if(dashed)pen.DashStyle=System.Drawing.Drawing2D.DashStyle.Dash;
            if(dotted)pen.DashStyle=System.Drawing.Drawing2D.DashStyle.Dot;
            g.FillPath(brush,path);g.DrawPath(pen,path);
        }
    }
    void Divider(Graphics g,float x,float y,float width){using(var pen=new Pen(Line,1))g.DrawLine(pen,x,y,x+width,y);}
    void Badge(Graphics g,string text,RectangleF rect,Color fg,Color fill) {Box(g,rect,fill,fill,8);Write(g,text,12,fg,new RectangleF(rect.X+9,rect.Y+5,rect.Width-15,22),true);}
    readonly Dictionary<string,Bitmap> emojiImages=new Dictionary<string,Bitmap>();
    static string EmojiKey(string value) {
        var parts=new List<string>();
        for(int i=0;i<value.Length;i++){int code=char.ConvertToUtf32(value,i);if(char.IsHighSurrogate(value[i]))i++;if(code!=0xfe0f)parts.Add(code.ToString("x",CultureInfo.InvariantCulture));}
        return string.Join("-",parts.ToArray());
    }
    Bitmap EmojiImage(string value) {
        Bitmap icon;if(emojiImages.TryGetValue(value,out icon))return icon;
        try{string path=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","app","public","emoji",EmojiKey(value)+".png");if(File.Exists(path))using(var source=new Bitmap(path))icon=new Bitmap(source);}
        catch(ArgumentException){}catch(IOException){}catch(UnauthorizedAccessException){}
        emojiImages[value]=icon;return icon;
    }
    void Avatar(Graphics g,string emoji,string color,float x,float y,float diameter,bool vivid) {
        Color fill=Color.FromArgb(77,83,73);
        if(color!=null&&System.Text.RegularExpressions.Regex.IsMatch(color,"^#[a-fA-F0-9]{6}$")) {
            var c=ColorTranslator.FromHtml(color);fill=vivid?c:Color.FromArgb((c.R+48)/2,(c.G+58)/2,(c.B+43)/2);
        }
        using(var brush=new SolidBrush(fill))g.FillEllipse(brush,x,y,diameter,diameter);
        var icon=string.IsNullOrEmpty(emoji)?null:EmojiImage(emoji);
        if(icon!=null){var saved=g.Save();g.InterpolationMode=System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;float inset=diameter*.16f;g.DrawImage(icon,new RectangleF(x+inset,y+inset,diameter-2*inset,diameter-2*inset));g.Restore(saved);return;}
        // Custom emoji use the system emoji font rather than the Japanese private font.
        using(var font=string.IsNullOrEmpty(emoji)?new Font(dashboardTypeface,diameter*.52f,FontStyle.Regular,GraphicsUnit.Pixel,JapaneseCharset):new Font("Segoe UI Emoji",diameter*.52f,FontStyle.Regular,GraphicsUnit.Pixel))
        using(var brush=new SolidBrush(Ink))using(var format=new StringFormat{Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center})g.DrawString(string.IsNullOrEmpty(emoji)?"?":emoji,font,brush,new RectangleF(x,y,diameter,diameter),format);
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);reportAreas.Clear();missedAreas.Clear();scheduleReportAreas.Clear();pendingReportsArea=RectangleF.Empty;unreservedArea=RectangleF.Empty;weeklySummaryArea=RectangleF.Empty;var g=e.Graphics;g.Clear(Background);
        g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
        bool portrait=ClientSize.Height>ClientSize.Width;
        float scale=Math.Min(ClientSize.Width/(portrait?760f:1100f),ClientSize.Height/(portrait?1120f:720f));if(scale<=0)return;
        float width=ClientSize.Width/scale-72,height=ClientSize.Height/scale-72;
        int shift=(int)(elapsed.Elapsed.TotalSeconds/30);
        float dx=18+(shift*7%25),dy=18+(shift*11%25);
        g.ScaleTransform(scale,scale);g.TranslateTransform(dx,dy);paintScale=scale;paintDx=dx;paintDy=dy;
        bool vivid=usePresence&&presence.IsPresent;
        Color fg=vivid?Color.FromArgb(238,239,224):Ink;
        double age=data==null?double.MaxValue:elapsed.Elapsed.TotalSeconds-receivedAt;
        // Return hit target follows the exact same motion and DPI transform as its drawing.
        returnArea=new RectangleF((width-150+dx)*scale,dy*scale,150*scale,42*scale);
        // The same cards, labels and avatars morph between sparse and detailed layouts.
        {
            Box(g,new RectangleF(0,0,42,42),Color.FromArgb(53,64,43),Line,14);
            Write(g,"♨",29,Green,new RectangleF(6,0,38,44));
            Write(g,"ふろじゅん",25,fg,new RectangleF(54,0,200,44),true);
            Write(g,data==null?"今日の夜～":DateTime.Parse(data.day,CultureInfo.InvariantCulture).ToString("M月d日（ddd）",CultureInfo.GetCultureInfo("ja-JP"))+"分",13,Muted,new RectangleF(2,51,360,25));
            Reveal(g,new RectangleF(width-150,0,150,42),delegate{
                Box(g,new RectangleF(width-150,0,150,42),Paper,Line,12);
                Write(g,"戻る  ·  Esc / F11",13,Muted,new RectangleF(width-135,10,130,26));
            });
            Divider(g,0,85,width);
        }
        float top=105,gap=20,left=width*.58f,right=width-left-gap;
        float compactLeft=width*.62f,compactRight=width-compactLeft-gap;
        float driftX=(shift*19%37),driftY=(shift*13%33);
        float compactTop=105+driftY,compactHeight=height*.72f;
        DashboardEntry layoutCurrent,layoutNext,layoutAfter;PeopleAt(ServerNow,out layoutCurrent,out layoutNext,out layoutAfter);
        float detailHeight=PendingCompletion(ServerNow)!=null&&layoutCurrent!=null?280:232;
        var main=MixRect(new RectangleF(driftX,compactTop,compactLeft-36,compactHeight),new RectangleF(0,top,left,detailHeight),(float)transition);
        var share=MixRect(new RectangleF(compactLeft+gap,compactTop,compactRight-36,compactHeight),new RectangleF(left+gap,top,right,Math.Max(1,height-top-44)),(float)transition);
        peopleArea=main;
        DrawPeople(g,peopleArea,fg,vivid,age);
        Box(g,share,Paper,Line);
        var compactLink=new RectangleF(share.X,share.Y,share.Width,182);
        var detailedLink=new RectangleF(0,top+detailHeight+20,left,Math.Max(1,height-top-detailHeight-64));
        var link=MixRect(compactLink,detailedLink,(float)transition);
        Reveal(g,link,delegate{Box(g,link,Paper,Line);});
        int qrSize=(int)Math.Min(link.Width*.41f,Math.Min(168,link.Height-48));
        qrSize=Math.Max(1,qrSize);
        float qrY=link.Y+Math.Max(12,(link.Height-qrSize-26)/2);
        DrawQr(g,link.X+14,qrY,qrSize,Muted);
        WriteFit(g,"家族用リンク",16,10,Green,new RectangleF(link.X+14,qrY+qrSize+3,qrSize,24),true);
        if(ReportUnreserved!=null&&data!=null&&data.phase=="ready"&&age<=20&&data.members!=null&&data.members.Length>0&&data.reportDays!=null&&data.reportDays.Length>0){
            var buttons=new RectangleF(link.X+qrSize+28,link.Y+18,Math.Max(1,link.Width-qrSize-44),Math.Max(1,link.Height-40));
            if(data.bathSummaryEnabled&&OpenBathSummary!=null){
                float half=(buttons.Height-8)/2;
                var summary=new RectangleF(buttons.X,buttons.Y+half+8,buttons.Width,half);
                weeklySummaryArea=DrawLinkButton(g,summary,"先週のまとめ");
                buttons.Height=half;
            }
            unreservedArea=DrawLinkButton(g,buttons,"入浴を報告");
        }
        var chart=MixRect(new RectangleF(share.X+18,share.Y+182,share.Width-36,Math.Max(1,share.Height-202)),new RectangleF(share.X+18,share.Y+18,share.Width-36,Math.Max(1,share.Height-36)),(float)transition);
        scheduleArea=chart;
        if(chart.Height>0){var state=g.Save();g.SetClip(scheduleArea);DrawVerticalSchedule(g,scheduleArea,fg,age);g.Restore(state);}
        DateTime utc=ServerNow;
        Write(g,utc.AddHours(9).ToString("HH:mm:ss"),Mix(48,34),fg,new RectangleF(width-430,-1,264,70),true);
        if(transition<.99)return;
        string health=problem.Length>0?problem:data==null?"読み込み中…":age>20?"更新が途絶えています":data.phase=="ready"?"サーバー接続中":"サーバー準備中";
        using(var brush=new SolidBrush(age>20&&data!=null?Orange:Green))g.FillEllipse(brush,1,height-24,6,6);
        Write(g,health+"  ·  最終更新 "+(data==null?"—":serverTime.AddHours(9).ToString("HH:mm:ss")),11,Muted,new RectangleF(14,height-32,width*.59f,24));
        Write(g,usePresence?presence.Status:"",10,Muted,new RectangleF(width*.6f,height-32,width*.4f,24));
    }
    RectangleF DrawLinkButton(Graphics g,RectangleF button,string text){
        Box(g,button,Paper,Green,8);
        WriteFit(g,text,19,10,Green,new RectangleF(button.X+7,button.Y+(button.Height-24)/2,Math.Max(1,button.Width-14),26),true);
        return HitArea(button);
    }
    DateTime ServerNow {get{return data==null?DateTime.UtcNow:serverTime.AddSeconds(elapsed.Elapsed.TotalSeconds-receivedAt);}}
    static int MinutesUntil(DateTime target,DateTime now){return (int)Math.Max(0,Math.Ceiling((target-now).TotalMinutes));}
    static DateTime Instant(string value){return DateTime.Parse(value,CultureInfo.InvariantCulture,DateTimeStyles.AdjustToUniversal|DateTimeStyles.AssumeUniversal);}
    void PeopleAt(DateTime now,out DashboardEntry current,out DashboardEntry next,out DashboardEntry afterNext) {
        current=null;next=null;afterNext=null;
        if(data==null)return;
        var confirmed=new List<DashboardEntry>();foreach(var entry in data.entries??new DashboardEntry[0])if(entry.kind=="予約"&&entry.notBathedAt==null&&!entry.archived)confirmed.Add(entry);
        confirmed.Sort((a,b)=>a.start.CompareTo(b.start));
        foreach(var entry in confirmed){if(entry.completedAt==null&&Instant(entry.startsAt)<=now&&now<Instant(entry.endsAt))current=entry;else if(Instant(entry.startsAt)>now){if(next==null)next=entry;else if(afterNext==null)afterNext=entry;}}
    }
    DashboardEntry PendingCompletion(DateTime now) {
        DashboardEntry result=null;foreach(var entry in data==null?new DashboardEntry[0]:data.entries??new DashboardEntry[0])if(entry.kind=="予約"&&entry.completedAt==null&&entry.notBathedAt==null&&!entry.archived&&entry.revision!=null&&Instant(entry.endsAt)<=now&&now<=Instant(entry.endsAt).AddMinutes(data.reportMinutes))if(result==null||entry.start>result.start)result=entry;return result;
    }
    void ReportButton(Graphics g,DashboardEntry entry,RectangleF rect) {
        if(Report==null||entry==null||entry.revision==null||entry.completedAt!=null||entry.notBathedAt!=null||entry.archived)return;
        Box(g,rect,Color.FromArgb(66,85,49),Green,10);Write(g,reportBusy?"送信中…":"完了を報告",14,Ink,new RectangleF(rect.X+10,rect.Y+10,rect.Width-16,28),true);
        reportAreas.Add(new KeyValuePair<RectangleF,DashboardEntry>(new RectangleF((rect.X+paintDx)*paintScale,(rect.Y+paintDy)*paintScale,rect.Width*paintScale,rect.Height*paintScale),entry));
    }
    RectangleF HitArea(RectangleF rect){return new RectangleF((rect.X+paintDx)*paintScale,(rect.Y+paintDy)*paintScale,rect.Width*paintScale,rect.Height*paintScale);}
    void ReportButtons(Graphics g,DashboardEntry entry,RectangleF rect){
        if(ReportNotBathed==null){ReportButton(g,entry,rect);return;}
        var positive=new RectangleF(rect.X-152,rect.Y,148,rect.Height);ReportButton(g,entry,positive);
        Box(g,rect,Paper,Line,10);Write(g,"入っていない",13,Muted,new RectangleF(rect.X+8,rect.Y+10,rect.Width-12,28),true);missedAreas.Add(new KeyValuePair<RectangleF,DashboardEntry>(HitArea(rect),entry));
    }
    Form ReportWindow(string title,int height){var form=new Form{Text=title,ClientSize=new Size(580,height),StartPosition=FormStartPosition.CenterParent,BackColor=Background,ForeColor=Ink,Font=Font,MinimizeBox=false,MaximizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog};form.AutoScaleDimensions=new SizeF(96,96);form.AutoScaleMode=AutoScaleMode.Dpi;new TouchScroll(form);return form;}
    Button ReportChoice(string title,DialogResult result,int top){return new Button{Text=title,DialogResult=result,Location=new Point(22,top),Size=new Size(536,48),BackColor=Paper,ForeColor=Ink,FlatStyle=FlatStyle.Flat};}
    void ChooseBathReport(){
        using(var form=ReportWindow("入浴を報告",250)){
            var reserved=ReportChoice("予約した入浴",DialogResult.Yes,32);
            reserved.Enabled=data!=null&&data.pendingReports!=null&&data.pendingReports.Length>0;
            var unreserved=ReportChoice("予約外の入浴",DialogResult.No,94);
            var close=ReportChoice("閉じる",DialogResult.Cancel,156);
            form.Controls.AddRange(new Control[]{reserved,unreserved,close});form.CancelButton=close;
            DialogResult choice=form.ShowDialog(this);
            if(choice==DialogResult.Yes)ChoosePendingReport();
            if(choice==DialogResult.No)ChooseUnreservedReport();
        }
    }
    void ChooseReport(DashboardEntry entry){
        using(var form=ReportWindow("入浴の報告",300)){
            form.Controls.Add(new Label{Text=entry.day+"分  "+entry.name+"\n"+Time(entry.start)+"〜"+Time(entry.start+entry.duration),Location=new Point(22,18),Size=new Size(536,78)});
            var complete=ReportChoice("完了を報告",DialogResult.Yes,106);var missed=ReportChoice("入っていない",DialogResult.No,164);var cancel=ReportChoice("キャンセル",DialogResult.Cancel,222);form.Controls.AddRange(new Control[]{complete,missed,cancel});form.CancelButton=cancel;
            var result=form.ShowDialog(this);if(result==DialogResult.Yes&&Report!=null){reportBusy=true;Report(entry);Invalidate();}else if(result==DialogResult.No)ConfirmNotBathed(entry);
        }
    }
    void ConfirmNotBathed(DashboardEntry entry){
        if(ReportNotBathed==null)return;
        using(var form=ReportWindow("入っていないと報告しますか？",250)){
            form.Controls.Add(new Label{Text=entry.name+"  "+Time(entry.start)+"〜"+Time(entry.start+entry.duration)+"\nこの予約を「入っていない」と記録します。\n確定後は変更できません。",Location=new Point(22,18),Size=new Size(536,84)});
            var confirm=ReportChoice("入っていないと確定",DialogResult.OK,124);var cancel=ReportChoice("キャンセル",DialogResult.Cancel,182);form.Controls.AddRange(new Control[]{confirm,cancel});form.CancelButton=cancel;
            if(form.ShowDialog(this)==DialogResult.OK){reportBusy=true;ReportNotBathed(entry);Invalidate();}
        }
    }
    void ChoosePendingReport(){
        var pending=data==null?new DashboardEntry[0]:data.pendingReports??new DashboardEntry[0];if(pending.Length==0)return;
        using(var form=ReportWindow("未報告の予定",460)){
            var list=new ListBox{Location=new Point(22,18),Size=new Size(536,300),ItemHeight=42,Font=Font};foreach(var entry in pending)list.Items.Add(entry.day+"  "+entry.name+"  "+Time(entry.start)+"〜"+Time(entry.start+entry.duration));list.SelectedIndex=0;
            var select=ReportChoice("この予約を報告する",DialogResult.OK,336);var cancel=ReportChoice("キャンセル",DialogResult.Cancel,394);form.Controls.AddRange(new Control[]{list,select,cancel});form.CancelButton=cancel;
            if(form.ShowDialog(this)==DialogResult.OK&&list.SelectedIndex>=0)ChooseReport(pending[list.SelectedIndex]);
        }
    }
    void ChooseUnreservedReport(){
        if(ReportUnreserved==null||data==null||data.reportDays==null||data.reportDays.Length==0||data.members==null||data.members.Length==0)return;
        var days=data.reportDays;var now=ServerNow;
        using(var form=ReportWindow("予約外の入浴を報告",520)){
            form.Controls.Add(new Label{Text="実際に入った時間を共有します。予約や希望は変更しません。",Location=new Point(22,14),Size=new Size(536,36)});
            var member=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Location=new Point(22,78),Width=536};foreach(var item in data.members)member.Items.Add(item);member.SelectedIndex=0;
            var day=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Location=new Point(22,136),Width=536};foreach(var item in days)day.Items.Add(item);
            var active=Array.Find(days,d=>Instant(d.day+"T00:00:00+09:00").AddMinutes(d.bathStart)<=now&&now<Instant(d.day+"T00:00:00+09:00").AddMinutes(d.bathEnd));day.SelectedIndex=active==null?days.Length-1:Array.IndexOf(days,active);
            var selectedDay=(DashboardReportDay)day.SelectedItem;int currentMinute=(int)Math.Floor((now-Instant(selectedDay.day+"T00:00:00+09:00")).TotalMinutes),endMinute=Math.Min(currentMinute,selectedDay.bathEnd),startMinute=Math.Max(selectedDay.bathStart,endMinute-30);
            var from=new DateTimePicker{Format=DateTimePickerFormat.Custom,CustomFormat="HH:mm",ShowUpDown=true,Location=new Point(22,196),Width=255,Value=DateTime.Today.AddMinutes(startMinute%1440)};
            var to=new DateTimePicker{Format=DateTimePickerFormat.Custom,CustomFormat="HH:mm",ShowUpDown=true,Location=new Point(300,196),Width=258,Value=DateTime.Today.AddMinutes(endMinute%1440)};
            var note=new TextBox{Multiline=true,MaxLength=300,Location=new Point(22,254),Size=new Size(536,72)};
            foreach(var label in new[]{new Label{Text="メンバー",Location=new Point(22,52),AutoSize=true},new Label{Text="どの日分に記録しますか",Location=new Point(22,112),AutoSize=true},new Label{Text="入った時刻",Location=new Point(22,172),AutoSize=true},new Label{Text="上がった時刻",Location=new Point(300,172),AutoSize=true},new Label{Text="備考（任意・300文字まで）",Location=new Point(22,230),AutoSize=true}})form.Controls.Add(label);
            form.Controls.Add(new Label{Text="日付の区切りより前の朝の入浴は、前日分です。時刻を確認してから報告してください。",Location=new Point(22,336),Size=new Size(536,46)});
            var submit=ReportChoice("入ったことを報告する",DialogResult.None,390);var cancel=ReportChoice("キャンセル",DialogResult.Cancel,448);UnreservedBathReport report=null;
            submit.Click+=delegate{
                var selected=day.SelectedItem as DashboardReportDay;var person=member.SelectedItem as DashboardMember;if(selected==null||person==null)return;
                int start=from.Value.Hour*60+from.Value.Minute,end=to.Value.Hour*60+to.Value.Minute;
                if(start<selected.bathStart)start+=1440;if(end<=start)end+=1440;
                if(end-start>=1440||Instant(selected.day+"T00:00:00+09:00").AddMinutes(end)>ServerNow){MessageBox.Show(form,"実際に入浴を終えた時刻までを入力してください。");return;}
                report=new UnreservedBathReport{memberId=person.id,day=selected.day,start=start,duration=end-start,note=note.Text,requestId=Guid.NewGuid().ToString("N")};form.DialogResult=DialogResult.OK;
            };
            form.Controls.AddRange(new Control[]{member,day,from,to,note,submit,cancel});form.CancelButton=cancel;
            if(form.ShowDialog(this)==DialogResult.OK&&report!=null){reportBusy=true;ReportUnreserved(report);Invalidate();}
        }
    }
    static string CountdownText(int minutes){return minutes<60?minutes+"分":minutes/60+"時間"+(minutes%60==0?"":minutes%60+"分");}
    string[] RemainingParts(DashboardEntry entry,DateTime now) {
        int minutes=MinutesUntil(Instant(entry.endsAt),now);string suffix=" | 〜"+Time(entry.start+entry.duration);
        if(minutes<60)return new[]{"あと ",minutes.ToString(CultureInfo.InvariantCulture)," 分"+suffix};
        if(minutes%60==0)return new[]{"あと ",(minutes/60).ToString(CultureInfo.InvariantCulture)," 時間"+suffix};
        return new[]{"あと ",(minutes/60).ToString(CultureInfo.InvariantCulture)," 時間 ",(minutes%60).ToString(CultureInfo.InvariantCulture)," 分"+suffix};
    }
    string UpcomingTime(DashboardEntry entry,DateTime now){return CountdownText(MinutesUntil(Instant(entry.startsAt),now))+"後 | "+Time(entry.start)+" 〜 "+Time(entry.start+entry.duration);}
    float RemainingWidth(Graphics g,DashboardEntry entry,DateTime now,float small,float large) {
        string[] parts=RemainingParts(entry,now);float width=0;
        for(int i=0;i<parts.Length;i++)width+=g.MeasureString(parts[i],TextFont(i%2==1?large:small,true),int.MaxValue,StringFormat.GenericTypographic).Width+2;
        return width;
    }
    bool RemainingFits(Graphics g,DashboardEntry entry,DateTime now,float width,out float nameWidth) {
        nameWidth=g.MeasureString(entry.name??"",TextFont(29,true),int.MaxValue,StringFormat.GenericTypographic).Width+8;
        return 42+18+nameWidth+20+RemainingWidth(g,entry,now,15,29)+8<=width;
    }
    float Baseline(float size){return size*dashboardTypeface.GetCellAscent(FontStyle.Bold)/dashboardTypeface.GetEmHeight(FontStyle.Bold);}
    void DrawRemaining(Graphics g,DashboardEntry entry,DateTime now,float x,float y,float width) {
        float small=Mix(24,15),large=Mix(80,29),height=Mix(106,40);
        string[] parts=RemainingParts(entry,now);float cursor=x;
        for(int i=0;i<parts.Length;i++) {
            float size=i%2==1?large:small;
            float measured=g.MeasureString(parts[i],TextFont(size,true),int.MaxValue,StringFormat.GenericTypographic).Width+2;
            Write(g,parts[i],size,Green,new RectangleF(cursor,y+Baseline(large)-Baseline(size),Math.Max(0,width-(cursor-x)),height),true);cursor+=measured;
        }
    }
    void DrawPeople(Graphics g,RectangleF rect,Color fg,bool vivid,double age) {
        Box(g,rect,Paper,Line);
        DateTime now=ServerNow;DashboardEntry current,next,afterNext;PeopleAt(now,out current,out next,out afterNext);
        var pending=PendingCompletion(now);var first=pending??current??next;var second=pending!=null?(current??next):current!=null?next:afterNext;
        float x=rect.X+24,w=rect.Width-48,y=rect.Y;
        bool canReport=age<=20&&first!=null&&(pending!=null||current!=null);
        Write(g,pending!=null?"入浴完了":current!=null?"入浴中":"次にお風呂に入る人",Mix(24,16),Green,new RectangleF(x,y+18,canReport?w-(ReportNotBathed==null?168:320):w,36),true);
        float avatarSize=Mix(68,42),nameX=x+avatarSize+18;
        if(first!=null&&age<=20)Avatar(g,first.emoji,first.color,x,y+Mix(67,64),avatarSize,vivid);
        var firstRect=new RectangleF(first==null?x:nameX,y+Mix(59,57),first==null?w:w-avatarSize-18,Mix(94,46));
        WriteFit(g,age>20?"更新待ち":first==null?"次の予約はありません":first.name,first==null?Mix(32,23):Mix(62,29),15,fg,firstRect,true);
        if(age<=20&&first!=null) {
            if(pending!=null)Write(g,"完了報告をお願いします",Mix(24,16),Green,new RectangleF(x,y+Mix(180,108),w,Mix(64,38)),true);
            else if(current!=null){
                float nameWidth;bool inline=RemainingFits(g,first,now,w,out nameWidth);
                var countdown=MixRect(new RectangleF(x,y+145,w,106),inline?new RectangleF(x+60+nameWidth+20,y+57,w-60-nameWidth-20,40):new RectangleF(x,y+104,w,40),(float)transition);
                DrawRemaining(g,first,now,countdown.X,countdown.Y,countdown.Width);
            }
            else Write(g,UpcomingTime(first,now),Mix(31,18),Green,new RectangleF(x,y+Mix(185,110),w,Mix(70,36)),true);
        }
        float divider=y+Mix(270,150);Divider(g,x,divider,w);
        if(canReport)ReportButtons(g,first,new RectangleF(x+w-154,y+14,154,44));
        Write(g,pending!=null&&current!=null?"入浴中":pending!=null||current!=null?"次に入る人":"その次に入る人",Mix(22,12),Green,new RectangleF(x,divider+Mix(23,10),w,34),true);
        var secondName=MixRect(new RectangleF(x,divider+65,w,70),new RectangleF(x,divider+37,Math.Min(150,w*.3f),30),(float)transition);
        var secondTime=MixRect(new RectangleF(x,divider+137,w,58),new RectangleF(x+Math.Min(150,w*.3f)+18,divider+37,w-Math.Min(150,w*.3f)-18,30),(float)transition);
        if(second==null)secondName.Width=w;
        WriteFit(g,age>20?"更新待ち":second==null?"次の予約はありません":second.name,second==null?Mix(28,16):Mix(44,17),14,fg,secondName,true);
        Write(g,age>20||second==null?"":pending!=null&&second==current?"あと "+CountdownText(MinutesUntil(Instant(current.endsAt),now))+" | 〜"+Time(current.start+current.duration):UpcomingTime(second,now),Mix(31,18),Green,secondTime,true);
        if(age<=20&&pending!=null&&current!=null)ReportButtons(g,current,new RectangleF(x+w-154,divider+Mix(16,76),154,44));
    }
    sealed class ChartPart {public int start,end;public double weight;}
    static float ChartY(int minute,List<ChartPart> parts,float top,float height) {
        double total=0,position=0;foreach(var part in parts)total+=part.weight;
        foreach(var part in parts){if(minute>=part.end)position+=part.weight;else if(minute>part.start){position+=(minute-part.start)/(double)(part.end-part.start)*part.weight;break;}else break;}
        return top+(float)(position/Math.Max(1,total))*height;
    }
    void DrawVerticalSchedule(Graphics g,RectangleF rect,Color fg,double age) {
        Write(g,"スケジュール",16,fg,new RectangleF(rect.X,rect.Y,rect.Width,30),true);
        if(data==null||age>20){Write(g,"更新待ち",13,Muted,new RectangleF(rect.X,rect.Y+42,rect.Width,28));return;}
        if(!data.priorityBookings&&age<=20&&(data.pendingReports??new DashboardEntry[0]).Length>0){var button=new RectangleF(rect.Right-130,rect.Y,130,30);Box(g,button,Paper,Line,6);Write(g,"未報告 "+data.pendingReports.Length+"件",11,Green,new RectangleF(button.X+8,button.Y+6,button.Width-12,22),true);pendingReportsArea=HitArea(button);}
        var untimed=data.untimedWishes??new DashboardUntimedWish[0];float untimedHeight=0;
        if(untimed.Length>0){
            Write(g,"時刻未定（使う時間）",11,Muted,new RectangleF(rect.X,rect.Y+29,rect.Width,20));
            int shown=Math.Min(6,untimed.Length);
            for(int i=0;i<shown;i+=2){string text=untimed[i].name+" · "+untimed[i].duration+"分";if(i+1<shown)text+=" ／ "+untimed[i+1].name+" · "+untimed[i+1].duration+"分";if(i+2>=shown&&untimed.Length>shown)text+=" ほか"+(untimed.Length-shown)+"人";Write(g,text,11,Muted,new RectangleF(rect.X,rect.Y+49+(i/2)*21,rect.Width,22));}
            untimedHeight=28+((shown+1)/2)*21;
        }
        var entries=new List<DashboardEntry>(data.entries??new DashboardEntry[0]);entries.Sort((a,b)=>a.start.CompareTo(b.start));
        if(entries.Count==0){Write(g,untimed.Length>0?"時刻が決まった予定はまだありません":"予約・希望はまだありません",12,Muted,new RectangleF(rect.X,rect.Y+42+untimedHeight,rect.Width,28));return;}
        var parts=new List<ChartPart>();int end=entries[0].start;
        foreach(var entry in entries){if(entry.start>end){parts.Add(new ChartPart{start=end,end=entry.start,weight=Math.Min(entry.start-end,60)});end=entry.start;}
            int to=entry.start+entry.duration;if(to>end){parts.Add(new ChartPart{start=end,end=to,weight=to-end});end=to;}}
        var lanes=new int[entries.Count];var laneCounts=new int[entries.Count];
        int first=0;
        while(first<entries.Count){
            int groupEnd=entries[first].start+entries[first].duration,index=first;
            var laneEnds=new List<int>();
            do{
                var entry=entries[index];
                int lane=laneEnds.FindIndex(endMinute=>endMinute<=entry.start);
                if(lane<0){lane=laneEnds.Count;laneEnds.Add(0);}
                laneEnds[lane]=entry.start+entry.duration;
                lanes[index]=lane;groupEnd=Math.Max(groupEnd,laneEnds[lane]);index++;
            }while(index<entries.Count&&entries[index].start<groupEnd);
            for(int member=first;member<index;member++)laneCounts[member]=laneEnds.Count;
            first=index;
        }
        float chartTop=rect.Y+43+untimedHeight,chartHeight=Math.Max(1,rect.Height-64-untimedHeight),trackX=rect.X+70,trackWidth=rect.Width-70;
        var ticks=new SortedSet<int>();foreach(var entry in entries){ticks.Add(entry.start);ticks.Add(entry.start+entry.duration);for(int minute=(entry.start/15+1)*15;minute<entry.start+entry.duration;minute+=15)ticks.Add(minute);}
        float last=-100;foreach(int tick in ticks){float lineY=ChartY(tick,parts,chartTop,chartHeight);if(lineY-last>=16){Write(g,Time(tick),11,Muted,new RectangleF(rect.X,lineY-8,68,22));last=lineY;using(var pen=new Pen(Line,1))g.DrawLine(pen,trackX,lineY,rect.Right,lineY);}}
        for(int i=0;i<entries.Count;i++) {
            var entry=entries[i];float y=ChartY(entry.start,parts,chartTop,chartHeight),bottom=ChartY(entry.start+entry.duration,parts,chartTop,chartHeight);
            bool failed=entry.kind=="失敗した予約",wish=entry.kind=="希望・未確定"||failed;
            bool conflict=!data.priorityBookings&&entry.notBathedAt==null&&entry.overlaps!=null&&entry.overlaps.Length>0;
            float laneWidth=trackWidth/laneCounts[i],x=trackX+lanes[i]*laneWidth;
            var bar=new RectangleF(x+2,y+1,Math.Max(1,laneWidth-4),Math.Max(3,bottom-y-2));
            Box(g,bar,wish?Paper:Color.FromArgb(48,62,38),conflict?Orange:Green,4,failed||wish&&!data.priorityBookings,wish&&!failed&&data.priorityBookings);
            if(entry.notBathedAt!=null)using(var brush=new System.Drawing.Drawing2D.HatchBrush(System.Drawing.Drawing2D.HatchStyle.ForwardDiagonal,Muted,Color.Transparent))g.FillRectangle(brush,bar);
            if(age<=20&&entry.kind=="予約"&&!entry.archived&&entry.completedAt==null&&entry.notBathedAt==null&&entry.revision!=null&&Instant(entry.startsAt)<=ServerNow)scheduleReportAreas.Add(new KeyValuePair<RectangleF,DashboardEntry>(HitArea(bar),entry));
            if(conflict)foreach(var overlap in entry.overlaps){float a=Math.Max(bar.Top,ChartY(overlap.start,parts,chartTop,chartHeight)),b=Math.Min(bar.Bottom,ChartY(overlap.end,parts,chartTop,chartHeight));if(b>a)using(var brush=new System.Drawing.Drawing2D.HatchBrush(System.Drawing.Drawing2D.HatchStyle.ForwardDiagonal,Color.FromArgb(150,Orange),Color.Transparent))g.FillRectangle(brush,Math.Max(bar.X,bar.Right-10),a,Math.Min(10,bar.Width),b-a);}
            if(entry.unreserved&&bar.Height>=18){
                WriteFit(g,entry.name,Mix(11,14),10,Green,new RectangleF(bar.X+4,bar.Y+2,Math.Max(1,bar.Width-8),20),true);
                if(bar.Height>=34)WriteFit(g,"予約外・入浴済み",10,8,Green,new RectangleF(bar.X+4,bar.Y+21,Math.Max(1,bar.Width-8),16),false);
            }else if(bar.Height>=18)Write(g,(entry.ticket=="guard"?"◇ ":entry.ticket=="skip"?"↗ ":entry.ticket=="extend"?"＋ ":"")+(entry.notBathedAt!=null?"入っていない · ":entry.completedAt!=null?"完了 · ":"")+entry.name+(entry.automatic!=0&&bar.Height<44?" · 自動予約":""),Mix(11,14),wish?Muted:Green,new RectangleF(bar.X+4,bar.Y+2,Math.Max(1,bar.Width-8),26),true);
            if(bar.Height>=44&&(wish||entry.automatic!=0))WriteFit(g,(wish?entry.kind:"")+(wish&&entry.automatic!=0?" · ":"")+(entry.automatic!=0?"自動予約":""),10,8,wish?Muted:Green,new RectangleF(bar.X+4,bar.Y+27,Math.Max(1,bar.Width-16),18),false);
        }
        foreach(var part in parts)if(part.end-part.start>=120&&part.weight==60){float y=ChartY((part.start+part.end)/2,parts,chartTop,chartHeight);Write(g,"〜",16,Muted,new RectangleF(trackX,y-10,trackWidth,24));}
    }
    void DrawQr(Graphics g,float x,float y,int size,Color fg) {
        var matrix=data==null?null:data.qr;
        if(matrix==null||matrix.Length==0||data.phase!="ready"||elapsed.Elapsed.TotalSeconds-receivedAt>20) {
            Write(g,"公開用リンクの準備後に",11,fg,new RectangleF(x-20,y+44,size+40,28));
            Write(g,"共有QRを表示します",11,fg,new RectangleF(x-12,y+70,size+24,28));return;
        }
        // Paint QR modules on integer physical pixels; do not antialias the code.
        var saved=g.Save();g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.None;
        int n=matrix.Length;float[] transform;using(var matrixTransform=g.Transform)transform=matrixTransform.Elements;float scale=transform[0];
        int unit=Math.Max(1,(int)(size*scale/(n+8))),actual=unit*(n+8);
        float px=(float)Math.Round(x*scale+transform[4]),py=(float)Math.Round(y*scale+transform[5]);
        g.ResetTransform();
        using(var light=new SolidBrush(Color.FromArgb(211,217,201)))g.FillRectangle(light,px,py,actual,actual);
        using(var dark=new SolidBrush(Background))for(int row=0;row<n;row++)for(int col=0;col<n;col++)if(matrix[row][col]=='1')g.FillRectangle(dark,px+(col+4)*unit,py+(row+4)*unit,unit,unit);
        g.Restore(saved);

    }
}
