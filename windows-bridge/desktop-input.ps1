$ErrorActionPreference = 'Stop'
$p = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PAYLOAD__')))
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CosmosInput {
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int X, int Y);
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
  public static int[] ClickLeft() {
    INPUT[] items = new INPUT[2];
    items[0].type = 0; items[0].U.mi.dwFlags = 0x0002;
    items[1].type = 0; items[1].U.mi.dwFlags = 0x0004;
    uint sent = SendInput(2, items, Marshal.SizeOf(typeof(INPUT)));
    int error = sent == 2 ? 0 : Marshal.GetLastWin32Error();
    return new int[] { 2, (int)sent, error };
  }
  public static int[] ClickRight() {
    INPUT[] items = new INPUT[2];
    items[0].type = 0; items[0].U.mi.dwFlags = 0x0008;
    items[1].type = 0; items[1].U.mi.dwFlags = 0x0010;
    uint sent = SendInput(2, items, Marshal.SizeOf(typeof(INPUT)));
    int error = sent == 2 ? 0 : Marshal.GetLastWin32Error();
    return new int[] { 2, (int)sent, error };
  }
  public static int[] ScrollWheel(int delta) {
    INPUT[] items = new INPUT[1];
    items[0].type = 0; items[0].U.mi.mouseData = unchecked((uint)delta); items[0].U.mi.dwFlags = 0x0800;
    uint sent = SendInput(1, items, Marshal.SizeOf(typeof(INPUT)));
    int error = sent == 1 ? 0 : Marshal.GetLastWin32Error();
    return new int[] { 1, (int)sent, error };
  }
  public static int[] PressVirtualKey(ushort key) {
    INPUT[] items = new INPUT[2];
    items[0].type = 1; items[0].U.ki.wVk = key;
    items[1].type = 1; items[1].U.ki.wVk = key; items[1].U.ki.dwFlags = 0x0002;
    uint sent = SendInput(2, items, Marshal.SizeOf(typeof(INPUT)));
    int error = sent == 2 ? 0 : Marshal.GetLastWin32Error();
    return new int[] { 2, (int)sent, error };
  }
  public static int[] PressChord(ushort modifier, ushort key) {
    INPUT[] items = new INPUT[4];
    items[0].type = 1; items[0].U.ki.wVk = modifier;
    items[1].type = 1; items[1].U.ki.wVk = key;
    items[2].type = 1; items[2].U.ki.wVk = key; items[2].U.ki.dwFlags = 0x0002;
    items[3].type = 1; items[3].U.ki.wVk = modifier; items[3].U.ki.dwFlags = 0x0002;
    uint sent = SendInput(4, items, Marshal.SizeOf(typeof(INPUT)));
    int error = sent == 4 ? 0 : Marshal.GetLastWin32Error();
    return new int[] { 4, (int)sent, error };
  }
}
'@
function Assert-Sent($stats, [string]$operation) {
  if ($stats[0] -ne $stats[1]) {
    throw "${operation}: SendInput передал $($stats[1]) из $($stats[0]) событий; Win32 error=$($stats[2])."
  }
}
switch ($p.action) {
  'move' {
    $x=[int]$p.x;$y=[int]$p.y
    if($x -lt 0 -or $y -lt 0 -or $x -gt 100000 -or $y -gt 100000){throw 'Некорректные координаты мыши.'}
    if(-not [CosmosInput]::SetCursorPos($x,$y)){throw "Не удалось переместить указатель мыши; Win32 error=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())."}
    [pscustomobject]@{ok=$true;verified=$true;action='move';x=$x;y=$y;dispatchAttempted=$true}|ConvertTo-Json -Compress
    exit 0
  }
  'scroll' {
    $amount=[int]$p.amount;$direction=[string]$p.direction
    if($amount -lt 1 -or $amount -gt 10 -or $direction -notin @('up','down')){throw 'Некорректные параметры прокрутки.'}
    $delta=120*$amount;if($direction -eq 'down'){$delta=-$delta}
    $stats=[CosmosInput]::ScrollWheel($delta);Assert-Sent $stats 'Прокрутка'
    [pscustomobject]@{ok=$false;code='DESKTOP_ACTION_UNVERIFIED';action='scroll';direction=$direction;amount=$amount;dispatchAttempted=$true;dispatchComplete=$true;verified=$false;requestedEvents=$stats[0];sentEvents=$stats[1]}|ConvertTo-Json -Compress
    exit 0
  }
  'click_right' {
    $x=[int]$p.x;$y=[int]$p.y
    if($x -lt 0 -or $y -lt 0 -or $x -gt 100000 -or $y -gt 100000){throw 'Некорректные координаты мыши.'}
    if(-not [CosmosInput]::SetCursorPos($x,$y)){throw "Не удалось установить указатель мыши; Win32 error=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())."}
    Start-Sleep -Milliseconds 40
    $stats=[CosmosInput]::ClickRight();Assert-Sent $stats 'Правая кнопка мыши'
    [pscustomobject]@{ok=$false;code='DESKTOP_ACTION_UNVERIFIED';action='click_right';dispatchAttempted=$true;dispatchComplete=$true;verified=$false;x=$x;y=$y;requestedEvents=$stats[0];sentEvents=$stats[1]}|ConvertTo-Json -Compress
    exit 0
  }
  'click' {
    $x = [int]$p.x; $y = [int]$p.y
    if ($x -lt 0 -or $y -lt 0 -or $x -gt 100000 -or $y -gt 100000) { throw 'Некорректные координаты мыши.' }
    if (-not [CosmosInput]::SetCursorPos($x, $y)) { throw "Не удалось установить указатель мыши; Win32 error=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())." }
    Start-Sleep -Milliseconds 40
    $stats = [CosmosInput]::ClickLeft()
    Assert-Sent $stats 'Клик мышью'
    [pscustomobject]@{ ok=$false; code='DESKTOP_ACTION_UNVERIFIED'; action='click'; dispatchAttempted=$true; dispatchComplete=$true; verified=$false; x=$x; y=$y; requestedEvents=$stats[0]; sentEvents=$stats[1]; error='Клик отправлен через SendInput. Результат не подтверждён; получи новый кадр экрана и проверь изменение. Не повторяй клик автоматически.' } | ConvertTo-Json -Compress
    exit 0
  }
  'press_key' {
    $key = [string]$p.key
    $stats = switch ($key) {
      'SPACE' { [CosmosInput]::PressVirtualKey(0x20) }
      'TAB' { [CosmosInput]::PressVirtualKey(0x09) }
      'ENTER' { [CosmosInput]::PressVirtualKey(0x0D) }
      'BACKSPACE' { [CosmosInput]::PressVirtualKey(0x08) }
      'ESC' { [CosmosInput]::PressVirtualKey(0x1B) }
      'UP' { [CosmosInput]::PressVirtualKey(0x26) }
      'DOWN' { [CosmosInput]::PressVirtualKey(0x28) }
      'LEFT' { [CosmosInput]::PressVirtualKey(0x25) }
      'RIGHT' { [CosmosInput]::PressVirtualKey(0x27) }
      'CTRL+L' { [CosmosInput]::PressChord(0x11,0x4C) }
      'CTRL+F' { [CosmosInput]::PressChord(0x11,0x46) }
      'CTRL+A' { [CosmosInput]::PressChord(0x11,0x41) }
      'CTRL+V' { [CosmosInput]::PressChord(0x11,0x56) }
      'MEDIA_PLAY_PAUSE' { [CosmosInput]::PressVirtualKey(0xB3) }
      'MEDIA_NEXT_TRACK' { [CosmosInput]::PressVirtualKey(0xB0) }
      'MEDIA_PREV_TRACK' { [CosmosInput]::PressVirtualKey(0xB1) }
      default { throw 'Клавиша не разрешена.' }
    }
    Assert-Sent $stats "Клавиша $key"
    [pscustomobject]@{ ok=$false; code='DESKTOP_ACTION_UNVERIFIED'; action='press_key'; dispatchAttempted=$true; dispatchComplete=$true; verified=$false; key=$key; requestedEvents=$stats[0]; sentEvents=$stats[1]; error='Клавиша отправлена через SendInput. Результат не подтверждён; получи новый кадр экрана и проверь изменение. Не повторяй автоматически.' } | ConvertTo-Json -Compress
    exit 0
  }
  'type_text' {
    $value = [string]$p.text
    if (-not $value -or $value.Length -gt 500) { throw 'Текст должен содержать от 1 до 500 символов.' }
    $stats = [CosmosInput]::SendUnicodeText($value)
    Assert-Sent $stats 'Ввод текста'
    [pscustomobject]@{ ok=$false; code='DESKTOP_ACTION_UNVERIFIED'; action='type_text'; dispatchAttempted=$true; dispatchComplete=$true; verified=$false; requestedEvents=$stats[0]; sentEvents=$stats[1]; error='Текст отправлен как Unicode-события SendInput. Результат не подтверждён; получи новый кадр экрана и проверь содержимое. Не повторяй ввод автоматически.' } | ConvertTo-Json -Compress
    exit 0
  }
  default { throw 'Разрешены move, click, click_right, scroll, press_key и type_text.' }
}
