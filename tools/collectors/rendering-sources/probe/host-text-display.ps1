# Read-only capture of this Windows host's display geometry, DPI and text-rendering (ClearType /
# DirectWrite) settings. Dev-host sample only: NOT a reference host. Writes JSON to the path given.
# Usage: powershell -NoProfile -File host-text-display.ps1 <out.json>
param([string]$Out)
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public class Dpi { [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v); [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
 [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint a, uint b, ref uint c, uint d); }
'@
[void][Dpi]::SetProcessDpiAwarenessContext([IntPtr](-4))  # per-monitor aware v2, so values are physical pixels
$o = [ordered]@{ host='dev-win11-local'; hostIsReference=$false; label='Development host sample, NOT a reference host'; captured=(Get-Date -Format 'yyyy-MM-dd') }
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$o.os = [ordered]@{ ProductName=$cv.ProductName; DisplayVersion=$cv.DisplayVersion; CurrentBuild=$cv.CurrentBuild; UBR=$cv.UBR }
$o.dpiForSystem = [Dpi]::GetDpiForSystem()
$o.screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { [ordered]@{ device=$_.DeviceName; primary=$_.Primary; boundsPx=@($_.Bounds.X,$_.Bounds.Y,$_.Bounds.Width,$_.Bounds.Height); workingAreaPx=@($_.WorkingArea.X,$_.WorkingArea.Y,$_.WorkingArea.Width,$_.WorkingArea.Height); bitsPerPixel=$_.BitsPerPixel } })
$spi = [ordered]@{}
foreach ($p in @(@('SPI_GETFONTSMOOTHING',0x004A),@('SPI_GETFONTSMOOTHINGTYPE',0x200A),@('SPI_GETFONTSMOOTHINGCONTRAST',0x200C),@('SPI_GETFONTSMOOTHINGORIENTATION',0x2012))) { $v=[uint32]0; [void][Dpi]::SystemParametersInfo([uint32]$p[1],0,[ref]$v,0); $spi[$p[0]]=$v }
$o.systemParametersInfo = $spi
$d = Get-ItemProperty 'HKCU:\Control Panel\Desktop'
$o.registryControlPanelDesktop = [ordered]@{ FontSmoothing=$d.FontSmoothing; FontSmoothingType=$d.FontSmoothingType; FontSmoothingGamma=$d.FontSmoothingGamma; FontSmoothingOrientation=$d.FontSmoothingOrientation; LogPixels=$d.LogPixels; Win8DpiScaling=$d.Win8DpiScaling }
$o.registryAvalonGraphics = @(Get-ChildItem 'HKCU:\Software\Microsoft\Avalon.Graphics' -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-ItemProperty $_.PSPath; [ordered]@{ key=$_.PSChildName; ClearTypeLevel=$p.ClearTypeLevel; GammaLevel=$p.GammaLevel; PixelStructure=$p.PixelStructure; TextContrastLevel=$p.TextContrastLevel; EnhancedContrastLevel=$p.EnhancedContrastLevel; GrayscaleEnhancedContrastLevel=$p.GrayscaleEnhancedContrastLevel } })
$o.note = 'An empty registryAvalonGraphics list means no per-display ClearType tuning keys exist under HKCU\Software\Microsoft\Avalon.Graphics on this host.'
$o | ConvertTo-Json -Depth 6 | Set-Content -Encoding ascii $Out
