$ErrorActionPreference = 'Stop'
$p = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PAYLOAD__')))
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CosmosInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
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
    $shell = New-Object -ComObject WScript.Shell
    $s = [string]$p.text
    $s = $s.Replace('{','{{}').Replace('}','{}}').Replace('+','{+}').Replace('^','{^}').Replace('%','{%}').Replace('~','{~}').Replace('(','{(}').Replace(')','{)}')
    $shell.SendKeys($s)
  }
}
Write-Output '{"ok":true}'
