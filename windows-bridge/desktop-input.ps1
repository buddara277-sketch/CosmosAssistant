$ErrorActionPreference = 'Stop'
$p = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PAYLOAD__')))
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CosmosInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public MOUSEINPUT mi;
  }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo;
  }
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  public static int[] SendUnicodeText(string value) {
    INPUT[] items = new INPUT[value.Length * 2];
    for (int i = 0; i < value.Length; i++) {
      items[i * 2].type = 1; items[i * 2].U.ki.wScan = value[i]; items[i * 2].U.ki.dwFlags = 4;
      items[i * 2 + 1].type = 1; items[i * 2 + 1].U.ki.wScan = value[i]; items[i * 2 + 1].U.ki.dwFlags = 6;
    }
    uint sent = SendInput((uint)items.Length, items, Marshal.SizeOf(typeof(INPUT)));
    int error = sent == items.Length ? 0 : Marshal.GetLastWin32Error();
    return new int[] { items.Length, (int)sent, error };
  }
}
'@
switch ($p.action) {
  'click' {
    if (-not [CosmosInput]::SetCursorPos([int]$p.x, [int]$p.y)) { throw 'Не удалось установить указатель мыши.' }
    Start-Sleep -Milliseconds 60
    [CosmosInput]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero)
    Start-Sleep -Milliseconds 70
    [CosmosInput]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)
  }
  'press_key' {
    if ($p.key -like 'MEDIA_*') {
      $vk = switch ($p.key) { 'MEDIA_PLAY_PAUSE' { 0xB3 } 'MEDIA_NEXT_TRACK' { 0xB0 } 'MEDIA_PREV_TRACK' { 0xB1 } }
      [CosmosInput]::keybd_event([byte]$vk,0,0,[UIntPtr]::Zero)
      Start-Sleep -Milliseconds 70
      [CosmosInput]::keybd_event([byte]$vk,0,2,[UIntPtr]::Zero)
    } else {
      $shell = New-Object -ComObject WScript.Shell
      $send = switch ($p.key) { 'SPACE' {' '} 'TAB' {'{TAB}'} 'ESC' {'{ESC}'} 'UP' {'{UP}'} 'DOWN' {'{DOWN}'} 'LEFT' {'{LEFT}'} 'RIGHT' {'{RIGHT}'} 'CTRL+L' {'^l'} 'CTRL+F' {'^f'} }
      $shell.SendKeys($send)
    }
  }
  'type_text' {
    $stats = [CosmosInput]::SendUnicodeText([string]$p.text)
    [pscustomobject]@{ ok=$false; code='DESKTOP_ACTION_UNVERIFIED'; action='type_text'; dispatchAttempted=$true; dispatchComplete=($stats[0] -eq $stats[1]); verified=$false; requestedEvents=$stats[0]; sentEvents=$stats[1]; win32LastError=$stats[2]; error='Клавиатурные события отправлены, но изменение целевого интерфейса не подтверждено. Получи новый кадр экрана и проверь результат; не повторяй ввод автоматически.' } | ConvertTo-Json -Compress
    exit 0
  }
}
[pscustomobject]@{ok=$false;code='DESKTOP_ACTION_UNVERIFIED';action=[string]$p.action;dispatchAttempted=$true;verified=$false;error='Команда рабочего стола отправлена, но изменение интерфейса не подтверждено. Получи новый кадр экрана и проверь результат; не повторяй действие автоматически.'}|ConvertTo-Json -Compress
