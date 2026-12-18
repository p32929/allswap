// Fire-and-forget desktop notification. Never throws, never blocks. No shell: args arrays only.
import { spawn } from 'node:child_process';

const PS = `try {
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$t = $x.GetElementsByTagName('text')
$t.Item(0).AppendChild($x.CreateTextNode('aswap')) | Out-Null
$t.Item(1).AppendChild($x.CreateTextNode($env:ASWAP_MSG)) | Out-Null
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('aswap').Show([Windows.UI.Notifications.ToastNotification]::new($x))
} catch {
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$i = New-Object System.Windows.Forms.NotifyIcon
$i.Icon = [System.Drawing.SystemIcons]::Information
$i.Visible = $true
$i.ShowBalloonTip(5000, 'aswap', $env:ASWAP_MSG, 'Info')
Start-Sleep 6
$i.Dispose()
}`;

// -> { cmd, args, env } for the platform, or null. The message never becomes code.
export function notifyCommand(msg, platform = process.platform) {
  const text = String(msg).replace(/\s+/g, ' ');
  if (platform === 'darwin') {
    const esc = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return { cmd: 'osascript', args: ['-e', `display notification "${esc}" with title "aswap"`], env: {} };
  }
  if (platform === 'linux') return { cmd: 'notify-send', args: ['--', 'aswap', text], env: {} };
  if (platform === 'win32') {
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PS, 'utf16le').toString('base64')], env: { ASWAP_MSG: text } };
  }
  return null;
}

export function notify(msg) {
  try {
    const c = notifyCommand(msg);
    if (!c) return;
    const ch = spawn(c.cmd, c.args, { env: { ...process.env, ...c.env }, stdio: 'ignore', detached: true });
    ch.on('error', () => {}); // e.g. notify-send not installed
    ch.unref();
  } catch {}
}
