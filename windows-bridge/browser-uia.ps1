param([Parameter(Mandatory=$true)][string]$PayloadBase64)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName System.Windows.Forms
  $p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64))|ConvertFrom-Json
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CosmosWindowProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
public static class CosmosKeyboardInput {
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo;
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
  $foregroundHwnd=[CosmosWindowProbe]::GetForegroundWindow();[uint32]$foregroundPid=0
  [void][CosmosWindowProbe]::GetWindowThreadProcessId($foregroundHwnd,[ref]$foregroundPid)
  $desktopMode=($p.args.desktopMode -eq $true)
  $root=[System.Windows.Automation.AutomationElement]::RootElement
  $edgeIds=New-Object 'System.Collections.Generic.HashSet[int]'
  Get-Process -Name msedge -ErrorAction SilentlyContinue|ForEach-Object{[void]$edgeIds.Add([int]$_.Id)}
  $windows=New-Object System.Collections.Generic.List[object]
  $top=$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
  foreach($w in $top){
    try{
      $procId=[int]$w.Current.ProcessId;$hwnd=[IntPtr]$w.Current.NativeWindowHandle;$title=[string]$w.Current.Name
      $allowed=if($desktopMode){$true}else{$edgeIds.Contains($procId)}
      if($allowed -and $hwnd -ne [IntPtr]::Zero -and -not $w.Current.IsOffscreen -and $title.Trim()){
        $windows.Add([pscustomobject]@{Element=$w;Pid=$procId;Title=$title;Hwnd=$hwnd})
      }
    }catch{}
  }
  if($windows.Count -eq 0){if($desktopMode){throw 'Не найдено видимых окон рабочего стола Windows.'}else{throw 'Не найдено видимое окно Microsoft Edge. Открой Edge и повтори команду.'}}
  function Normalize-WindowText([string]$value){return (($value -replace '[\u200B\u200C\u200D\uFEFF\u2060]','' -replace '\u00A0',' ' -replace '\s+',' ').Trim())}
  $wanted=[string]$p.args.windowTitle
  $wantedPid=0;if($null -ne $p.args.processId){$wantedPid=[int]$p.args.processId}
  $wantedHwnd=[string]$p.args.windowHwnd
  $window=$null
  if($wantedHwnd -or $wantedPid -gt 0){
    $matches=@($windows|Where-Object{
      $pidMatch=($wantedPid -le 0 -or $_.Pid -eq $wantedPid)
      $hwndMatch=(!$wantedHwnd -or ([string]$_.Hwnd.ToInt64()) -eq $wantedHwnd)
      $pidMatch -and $hwndMatch
    })
    if($matches.Count -ne 1){throw "UIA_WINDOW_IDENTITY_NOT_FOUND: окно Edge не найдено однозначно по processId=$wantedPid, windowHwnd='$wantedHwnd'. Обнови get_browser_tabs и передай processId вместе с windowHwnd."}
    $window=$matches[0]
  }
  elseif($wanted){
    $normalizedWanted=Normalize-WindowText $wanted
    $matches=@($windows|Where-Object{(Normalize-WindowText $_.Title).IndexOf($normalizedWanted,[StringComparison]::OrdinalIgnoreCase)-ge 0})
    if($matches.Count -ne 1){throw "UIA_WINDOW_TITLE_NOT_FOUND: окно Edge по нормализованному фрагменту '$normalizedWanted' не найдено однозначно."}
    $window=$matches[0]
  }
  elseif($null -ne $p.args.windowIndex){
    $idx=[int]$p.args.windowIndex
    if($idx -lt 0 -or $idx -ge $windows.Count){throw "UIA_WINDOW_INDEX_INVALID: windowIndex=$idx вне списка из $($windows.Count) окон."}
    $window=$windows[$idx]
  }
  else{$foreground=@($windows|Where-Object{$_.Pid -eq [int]$foregroundPid -and $_.Hwnd -eq $foregroundHwnd});if($foreground.Count -eq 1){$window=$foreground[0]}elseif($windows.Count -eq 1){$window=$windows[0]}else{throw 'UIA_WINDOW_AMBIGUOUS: не удалось однозначно определить активное окно Edge. Передай processId и windowHwnd из get_browser_tabs.'}}
  $desc=$window.Element.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $all=New-Object System.Collections.Generic.List[object]
  for($i=0;$i-lt$desc.Count;$i++){try{$all.Add($desc.Item($i))}catch{}}
  function Get-Value($el){try{$v=$el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern);return [string]$v.Current.Value}catch{if($desktopMode -and $el.Current.ControlType -in @([System.Windows.Automation.ControlType]::Edit,[System.Windows.Automation.ControlType]::Document)){try{$t=$el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern);return [string]$t.DocumentRange.GetText(12000)}catch{}};return ''}}
  function Get-Name($el){try{return (Normalize-WindowText ([string]$el.Current.Name))}catch{return ''}}
  function Get-Type($el){try{return [string]$el.Current.ControlType.ProgrammaticName}catch{return ''}}
  function Get-RuntimeId($el){try{return (@($el.GetRuntimeId()) -join '.') }catch{return ''}}
  function Get-PatternNames($el){$names=New-Object System.Collections.Generic.List[string];$checks=@(@('Invoke',[System.Windows.Automation.InvokePattern]::Pattern),@('Value',[System.Windows.Automation.ValuePattern]::Pattern),@('SelectionItem',[System.Windows.Automation.SelectionItemPattern]::Pattern),@('ExpandCollapse',[System.Windows.Automation.ExpandCollapsePattern]::Pattern),@('Scroll',[System.Windows.Automation.ScrollPattern]::Pattern),@('Text',[System.Windows.Automation.TextPattern]::Pattern));foreach($item in $checks){try{$null=$el.GetCurrentPattern($item[1]);$names.Add([string]$item[0])}catch{}};return @($names.ToArray())}
  function Get-Tabs(){ $list=New-Object System.Collections.Generic.List[object];$idx=0;foreach($el in $all){try{if((Get-Type $el)-eq 'ControlType.TabItem'){$list.Add([pscustomobject]@{index=$idx;title=(Get-Name $el);selected=[bool]$el.Current.IsKeyboardFocusable -and ((Get-Name $el)-eq (Get-Name $el));enabled=[bool]$el.Current.IsEnabled});$idx++}}catch{}};return @($list.ToArray()) }
  function Get-ForegroundIdentity(){
    $hwnd=[CosmosWindowProbe]::GetForegroundWindow();[uint32]$processId=0
    [void][CosmosWindowProbe]::GetWindowThreadProcessId($hwnd,[ref]$processId)
    return [pscustomobject]@{Hwnd=$hwnd;Pid=[int]$processId}
  }
  function Assert-TargetWindowForeground([string]$action){
    $current=Get-ForegroundIdentity
    if($current.Hwnd -ne $window.Hwnd -or $current.Pid -ne $window.Pid){
      throw "TARGET_WINDOW_NOT_FOREGROUND: действие '$action' отменено. Целевое окно Edge HWND=$($window.Hwnd), PID=$($window.Pid); активное HWND=$($current.Hwnd), PID=$($current.Pid). Переключись на нужное окно Edge и повтори."
    }
  }
  function Assert-ElementBelongsToTarget($el){
    try{$elementPid=[int]$el.Current.ProcessId}catch{throw 'Не удалось проверить PID UIA-элемента.'}
    if($elementPid -ne $window.Pid){throw "UIA_ELEMENT_WRONG_PROCESS: элемент принадлежит PID=$elementPid, целевое окно Edge PID=$($window.Pid)."}
  }
  function Find-CurrentElementByRuntimeId([string]$runtimeId){
    $fresh=$window.Element.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
    $matches=New-Object System.Collections.Generic.List[object]
    foreach($candidate in $fresh){try{if((Get-RuntimeId $candidate) -eq $runtimeId){$matches.Add($candidate)}}catch{}}
    if($matches.Count -ne 1){throw "UIA_ELEMENT_STALE: после действия элемент runtimeId=$runtimeId не найден однозначно в обновлённом дереве."}
    return $matches[0]
  }
  switch([string]$p.action){
    'list_windows' {
      $items=New-Object System.Collections.Generic.List[object]
      foreach($w in $windows){
        $processName=''
        try{$processName=(Get-Process -Id $w.Pid -ErrorAction Stop).ProcessName}catch{}
        $items.Add([pscustomobject]@{title=$w.Title;processName=$processName;pid=$w.Pid;hwnd=[string]$w.Hwnd;foreground=($w.Hwnd -eq $foregroundHwnd -and $w.Pid -eq [int]$foregroundPid)})
      }
      @{ok=$true;desktopMode=$desktopMode;foregroundHwnd=[string]$foregroundHwnd;foregroundPid=[int]$foregroundPid;windows=@($items.ToArray());message='Видимые окна Windows перечислены через UI Automation. Для управления выбери foreground-окно или передай его заголовок.'}|ConvertTo-Json -Depth 5 -Compress
    }
    'list_tabs' {
      $tabs=New-Object System.Collections.Generic.List[object];$windex=0
      $windowInfo=New-Object System.Collections.Generic.List[object]
      foreach($w in $windows){
        $items=$w.Element.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        $n=0;$activeUrl=''
        for($i=0;$i -lt $items.Count;$i++){try{$e=$items.Item($i);if($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and $e.Current.AutomationId -eq 'addressEditBox'){$activeUrl=Get-Value $e;break}}catch{}}
        for($i=0;$i -lt $items.Count;$i++){try{$e=$items.Item($i);if($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::TabItem){$sel=$false;try{$sp=$e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern);$sel=[bool]$sp.Current.IsSelected}catch{};$tabs.Add([pscustomobject]@{windowIndex=$windex;windowTitle=(Normalize-WindowText $w.Title);processId=$w.Pid;windowHwnd=[string]$w.Hwnd;tabIndex=$n;title=(Get-Name $e);selected=$sel;enabled=[bool]$e.Current.IsEnabled});$n++}}catch{}}
        $fg=Get-ForegroundIdentity;$windowInfo.Add([pscustomobject]@{title=(Normalize-WindowText $w.Title);processId=$w.Pid;windowHwnd=[string]$w.Hwnd;windowIndex=$windex;foreground=($w.Hwnd -eq $fg.Hwnd -and $w.Pid -eq $fg.Pid);activeUrl=$activeUrl});$windex++
      }
      @{ok=$true;windows=@($windowInfo.ToArray());tabs=@($tabs.ToArray());message='Список вкладок Edge получен через Windows UI Automation; URL доступен для активной вкладки каждого окна.'}|ConvertTo-Json -Depth 6 -Compress
    }
    'switch_tab' {
      $tabs=@($all|Where-Object{(Get-Type $_)-eq'ControlType.TabItem'})
      $title=[string]$p.args.tabTitle;$idx=-1
      if($title){$hits=@($tabs|Where-Object{(Get-Name $_).IndexOf($title,[StringComparison]::OrdinalIgnoreCase)-ge 0});if($hits.Count-ne 1){throw "Вкладка '$title' не найдена однозначно."};$tab=$hits[0]}
      else{if($null -eq $p.args.tabIndex){throw 'Укажи tabTitle или tabIndex из списка вкладок.'};$idx=[int]$p.args.tabIndex;if($idx -lt 0 -or $idx -ge $tabs.Count){throw 'Укажи действующий tabIndex из списка вкладок.'};$tab=$tabs[$idx]}
      Assert-TargetWindowForeground 'switch_tab'
      $tabRuntimeId=Get-RuntimeId $tab
      try{$sel=$tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern);$sel.Select()}catch{try{$inv=$tab.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$inv.Invoke()}catch{throw 'Windows UI Automation не смог переключить эту вкладку.'}}
      Start-Sleep -Milliseconds 350
      Assert-TargetWindowForeground 'switch_tab post-action'
      $tabAfter=Find-CurrentElementByRuntimeId $tabRuntimeId
      $selected=$false
      try{$selectedPattern=$tabAfter.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern);$selected=[bool]$selectedPattern.Current.IsSelected}catch{}
      if(-not$selected){@{ok=$false;code='TAB_SWITCH_UNVERIFIED';dispatchAttempted=$true;verified=$false;title=(Get-Name $tabAfter);error='Команда переключения вкладки отправлена, но UIA не подтвердил выбранное состояние. Не повторяй действие автоматически.'}|ConvertTo-Json -Compress;exit 0}
      @{ok=$true;verified=$true;verification='selection_item_is_selected';title=(Get-Name $tabAfter);message='Переключение вкладки подтверждено состоянием SelectionItem.IsSelected.'}|ConvertTo-Json -Compress
    }
    'snapshot' {
      $q=[string]$p.args.query;$out=New-Object System.Collections.Generic.List[object]
      $maxNodes=if($p.args.maxNodes){[Math]::Max(100,[Math]::Min(10000,[int]$p.args.maxNodes))}else{5000}
      $maxResults=if($p.args.maxResults){[Math]::Max(1,[Math]::Min(1000,[int]$p.args.maxResults))}else{300}
      $includeOffscreen=($p.args.includeOffscreen -eq $true);$includeDisabled=($p.args.includeDisabled -eq $true)
      $types=@();if($p.args.controlTypes){$types=@($p.args.controlTypes|ForEach-Object{[string]$_})}
      $processed=0;$matched=0;$truncated=$false
      foreach($el in $all){
        if($processed -ge $maxNodes){$truncated=$true;break};$processed++
        try{
          $type=Get-Type $el;$name=Get-Name $el;$aid=[string]$el.Current.AutomationId;$help=[string]$el.Current.HelpText;$val=Get-Value $el
          $enabled=[bool]$el.Current.IsEnabled;$offscreen=[bool]$el.Current.IsOffscreen
          if((-not $includeOffscreen) -and $offscreen){continue};if((-not $includeDisabled) -and (-not $enabled)){continue}
          if($types.Count -gt 0 -and -not ($types | Where-Object { $type -eq [string]$_ -or $type -eq ("ControlType."+[string]$_) -or $type -like ("*."+[string]$_) })){continue}
          if($q -and ($name+" "+$aid+" "+$help+" "+$val).IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -lt 0){continue}
          $matched++;if($out.Count -ge $maxResults){$truncated=$true;continue}
          $r=$el.Current.BoundingRectangle
          $out.Add([pscustomobject]@{runtimeId=(Get-RuntimeId $el);name=$name;controlType=$type;automationId=$aid;helpText=$help;value=$val;enabled=$enabled;offscreen=$offscreen;keyboardFocusable=[bool]$el.Current.IsKeyboardFocusable;password=[bool]$el.Current.IsPassword;patterns=(Get-PatternNames $el);bounds=@([int]$r.X,[int]$r.Y,[int]$r.Width,[int]$r.Height)})
        }catch{}
      }
      $currentForeground=Get-ForegroundIdentity
      @{ok=$true;windowTitle=$window.Title;windowPid=$window.Pid;windowHwnd=[string]$window.Hwnd;foregroundHwnd=[string]$currentForeground.Hwnd;foregroundPid=$currentForeground.Pid;foregroundWindow=($window.Hwnd -eq $currentForeground.Hwnd -and $window.Pid -eq $currentForeground.Pid);totalNodes=$desc.Count;processedNodes=$processed;matchedCount=$matched;count=$out.Count;truncated=$truncated;controls=@($out.ToArray());message='Снимок UI Automation. runtimeId можно передать для точного выбора элемента.'}|ConvertTo-Json -Depth 8 -Compress
    }
    'read_page' {
      $activeUrl=''
      foreach($el in $all){try{if((Get-Type $el)-eq 'ControlType.Edit' -and [string]$el.Current.AutomationId -eq 'addressEditBox'){$activeUrl=Get-Value $el;break}}catch{}}
      $documentParts=New-Object System.Collections.Generic.List[string]
      foreach($el in $all){
        try{
          if($el.Current.IsOffscreen){continue}
          if((Get-Type $el)-eq 'ControlType.Document'){
            $pattern=$el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
            $value=[string]$pattern.DocumentRange.GetText(20000)
            $value=($value -replace '\s+',' ').Trim()
            if($value){$documentParts.Add($value)}
          }
        }catch{}
      }
      $pageText=''
      if($documentParts.Count -gt 0){$pageText=$documentParts -join "`n"}
      else{
        $parts=New-Object System.Collections.Generic.List[string]
        $seen=New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
        foreach($el in $all){
          try{
            if($el.Current.IsOffscreen){continue}
            $type=Get-Type $el
            if($type -notin @('ControlType.Text','ControlType.Heading','ControlType.ListItem','ControlType.Hyperlink','ControlType.Button','ControlType.TabItem')){continue}
            $value=Get-Name $el
            if($value -and $seen.Add($value)){$parts.Add($value)}
          }catch{}
        }
        $pageText=$parts -join "`n"
      }
      $pageText=$pageText.Trim()
      if($pageText.Length -gt 20000){$pageText=$pageText.Substring(0,20000)}
      if(-not $pageText){@{ok=$false;code='UIA_PAGE_TEXT_UNAVAILABLE';error='Edge не предоставил текст страницы через UI Automation. Снимок доступных элементов можно получить через get_browser_controls.'}|ConvertTo-Json -Compress;exit 0}
      @{ok=$true;mode='uia';title=$window.Title;url=$activeUrl;text=$pageText;message='Доступный текст активной страницы прочитан через Windows UI Automation; DOM/CDP не использовались.'}|ConvertTo-Json -Depth 5 -Compress
    }
    'click_at' {
      Assert-TargetWindowForeground 'click_at'
      $x=[int]$p.args.x;$y=[int]$p.args.y
      if($x -lt 0 -or $y -lt 0 -or $x -gt 100000 -or $y -gt 100000){throw 'Некорректные координаты UIA-нажатия.'}
      [System.Windows.Forms.Cursor]::Position=New-Object System.Drawing.Point($x,$y)
      $point=New-Object System.Windows.Point($x,$y)
      $current=[System.Windows.Automation.AutomationElement]::FromPoint($point)
      $candidate=$null;$chosenPattern=$null
      for($depth=0;$depth -lt 10 -and $null -ne $current;$depth++){
        try{
          if([int]$current.Current.ProcessId -ne $window.Pid){break}
          $type=Get-Type $current
          if($type -in @('ControlType.Button','ControlType.Hyperlink','ControlType.TabItem','ControlType.MenuItem','ControlType.CheckBox','ControlType.RadioButton','ControlType.ComboBox','ControlType.ListItem')){
            foreach($pattern in @([System.Windows.Automation.InvokePattern]::Pattern,[System.Windows.Automation.SelectionItemPattern]::Pattern,[System.Windows.Automation.ExpandCollapsePattern]::Pattern)){
              try{$null=$current.GetCurrentPattern($pattern);$candidate=$current;$chosenPattern=$pattern;break}catch{}
            }
            if($null -ne $candidate){break}
          }
          $current=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($current)
        }catch{break}
      }
      if($null -eq $candidate){
        @{ok=$false;code='UIA_POINT_NOT_CLICKABLE';error='В точке нет доступного UI Automation элемента с Invoke/SelectionItem/ExpandCollapse. Можно использовать резервный координатный ввод.';x=$x;y=$y}|ConvertTo-Json -Compress
        exit 0
      }
      Assert-TargetWindowForeground 'click_at invoke'
      Assert-ElementBelongsToTarget $candidate
      $label=Get-Name $candidate
      $risky='(отправ|опубликов|публикац|удал|купить|оплат|плат[её]ж|заказ|оформ|отклик|подпис|лайк|сохран|добав|корзин|регист|войти|вход|авторизац|submit|send|publish|delete|remove|buy|pay|checkout|order|purchase|apply|subscribe|like|save|add|cart|register|login|sign\s?in|follow|invite|share)'
      if($label -match $risky -and -not $p.confirmed){
        @{ok=$false;code='CONFIRMATION_REQUIRED';error="Нажатие '$label' может выполнить внешнее действие и требует подтверждения."}|ConvertTo-Json -Compress
        exit 0
      }
      if($chosenPattern-eq[System.Windows.Automation.InvokePattern]::Pattern){$candidate.GetCurrentPattern($chosenPattern).Invoke()}
      elseif($chosenPattern-eq[System.Windows.Automation.SelectionItemPattern]::Pattern){$candidate.GetCurrentPattern($chosenPattern).Select()}
      else{$candidate.GetCurrentPattern($chosenPattern).Expand()}
      Assert-TargetWindowForeground 'click_at post-action'
      @{ok=$false;code='ACTION_SENT_UNVERIFIED';actionSent=$true;verified=$false;dispatchMethod='uia-invoke';label=$label;controlType=(Get-Type $candidate);x=$x;y=$y;error="Команда нажатия '$label' отправлена через Windows UI Automation. Изменение интерфейса ещё не подтверждено; получи новый кадр и проверь результат."}|ConvertTo-Json -Compress
    }
    'click' {
      $q=[string]$p.args.text;$runtimeId=[string]$p.args.runtimeId;if(-not$q -and -not$runtimeId){throw 'Укажи text или runtimeId из get_browser_controls.'};if($q.Length -gt 160){throw 'Подпись не должна превышать 160 символов.'}
      $typeFilter=[string]$p.args.controlType
      $hits=@($all|Where-Object{try{$name=Get-Name $_;$type=Get-Type $_;$aid=[string]$_.Current.AutomationId;$help=[string]$_.Current.HelpText;$rid=Get-RuntimeId $_;$match=if($runtimeId){$rid -eq $runtimeId}else{($name.IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($aid.IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($help.IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -ge 0)};(-not $_.Current.IsOffscreen) -and $_.Current.IsEnabled -and $match -and (-not $typeFilter -or $type -like ('*'+$typeFilter+'*'))}catch{$false}})
      if($hits.Count-ne 1){throw "Элемент '$q' найден не однозначно (совпадений: $($hits.Count)). Сначала вызови get_browser_controls с фильтром."}
      $el=$hits[0];$label=Get-Name $el
      Assert-TargetWindowForeground 'click';Assert-ElementBelongsToTarget $el
      $risky='(отправ|опубликов|публикац|удал|купить|оплат|плат[её]ж|заказ|оформ|отклик|подпис|лайк|сохран|добав|корзин|регист|войти|вход|авторизац|submit|send|publish|delete|remove|buy|pay|checkout|order|purchase|apply|subscribe|like|save|add|cart|register|login|sign\s?in|follow|invite|share)'
      if($label -match $risky -and -not $p.confirmed){@{ok=$false;code='CONFIRMATION_REQUIRED';error="Нажатие '$label' может выполнить внешнее действие и требует подтверждения."}|ConvertTo-Json -Compress;exit 0}
      $done=$false
      foreach($pattern in @([System.Windows.Automation.InvokePattern]::Pattern,[System.Windows.Automation.SelectionItemPattern]::Pattern,[System.Windows.Automation.ExpandCollapsePattern]::Pattern)){try{$pat=$el.GetCurrentPattern($pattern);if($pattern-eq[System.Windows.Automation.InvokePattern]::Pattern){$pat.Invoke()}elseif($pattern-eq[System.Windows.Automation.SelectionItemPattern]::Pattern){$pat.Select()}else{$pat.Expand()};$done=$true;break}catch{}}
      if(-not$done){throw 'Для найденного элемента нет доступного Invoke/SelectionItem/ExpandCollapse pattern.'}
      Assert-TargetWindowForeground 'click post-action'
      @{ok=$false;code='ACTION_SENT_UNVERIFIED';actionSent=$true;verified=$false;label=$label;controlType=(Get-Type $el);error="Команда нажатия '$label' отправлена, но изменение интерфейса не подтверждено. Не повторяй клик; сначала получи новый снимок страницы и проверь результат."}|ConvertTo-Json -Compress
    }
    'type' {
      $q=[string]$p.args.field;$value=[string]$p.args.text;$runtimeId=[string]$p.args.runtimeId
      if((-not$q -and -not$runtimeId) -or $value.Length -gt 12000){throw 'Укажи field или runtimeId; текст не должен превышать 12000 символов.'}
      $hits=@($all|Where-Object{try{$type=Get-Type $_;$name=Get-Name $_;$aid=[string]$_.Current.AutomationId;$help=[string]$_.Current.HelpText;$rid=Get-RuntimeId $_;$match=if($runtimeId){$rid -eq $runtimeId}else{($name.IndexOf($q,[StringComparison]::OrdinalIgnoreCase)-ge 0)-or($aid.IndexOf($q,[StringComparison]::OrdinalIgnoreCase)-ge 0)-or($help.IndexOf($q,[StringComparison]::OrdinalIgnoreCase)-ge 0)};$editable=if($desktopMode){$type -in @('ControlType.Edit','ControlType.Document')}else{$type -eq 'ControlType.Edit'};$editable -and (-not $_.Current.IsOffscreen) -and $_.Current.IsEnabled -and $_.Current.IsKeyboardFocusable -and (-not $_.Current.IsPassword) -and $match}catch{$false}})
      if($hits.Count-ne 1){throw "Поле '$q' не найдено однозначно (совпадений: $($hits.Count))."}
      $el=$hits[0];Assert-TargetWindowForeground 'type';Assert-ElementBelongsToTarget $el
      $valuePattern=$null;$textPattern=$null
      try{$valuePattern=$el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)}catch{}
      if($valuePattern){if([bool]$valuePattern.Current.IsReadOnly){throw 'Поле доступно только для чтения.'}}
      elseif($desktopMode){try{$textPattern=$el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)}catch{throw 'Элемент не предоставляет ValuePattern или TextPattern для проверки ввода.'}}
      else{throw 'Поле не предоставляет ValuePattern для безопасной проверки значения.'}
      $runtimeId=Get-RuntimeId $el
      $el.SetFocus()
      Start-Sleep -Milliseconds 100
      Assert-TargetWindowForeground 'type after focus'
      if(-not [bool]$el.Current.HasKeyboardFocus){throw 'UIA_FOCUS_NOT_CONFIRMED: целевое поле не получило клавиатурный фокус.'}
      Assert-TargetWindowForeground 'type before select-all'
      [System.Windows.Forms.SendKeys]::SendWait('^a')
      Assert-TargetWindowForeground 'type before unicode input'
      $stats=[CosmosKeyboardInput]::SendUnicodeText($value)
      if($stats[0] -ne $stats[1]){throw "SENDINPUT_PARTIAL: отправлено $($stats[1]) из $($stats[0]) событий; Win32 error=$($stats[2])."}
      Start-Sleep -Milliseconds 120
      Assert-TargetWindowForeground 'type post-input'
      $afterEl=Find-CurrentElementByRuntimeId $runtimeId
      Assert-ElementBelongsToTarget $afterEl
      if(-not [bool]$afterEl.Current.HasKeyboardFocus){throw 'UIA_FOCUS_LOST: после ввода целевое поле потеряло клавиатурный фокус.'}
      if($valuePattern){$read=Get-Value $afterEl}
      else{try{$afterTextPattern=$afterEl.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern);$read=[string]$afterTextPattern.DocumentRange.GetText(12000)}catch{throw 'INPUT_READBACK_UNAVAILABLE: TextPattern больше не предоставляет содержимое после ввода.'}}
      if($read -ne $value){throw "INPUT_READBACK_MISMATCH: физический ввод отправлен, но значение поля не совпало. Получено: '$read'."}
      @{ok=$true;field=(Get-Name $afterEl);verified=$true;verification='foreground_sendinput_value_readback';requestedEvents=$stats[0];sentEvents=$stats[1];value=$read;message='Текст отправлен как реальные клавиатурные события в активное окно; фокус и значение поля проверены повторным чтением UIA.'}|ConvertTo-Json -Depth 4 -Compress
    }
    'press_key' {
      $key=[string]$p.args.key;$allowed=@('ENTER','TAB','ESC','ESCAPE','UP','DOWN','LEFT','RIGHT','SPACE','CTRL+A','CTRL+L','CTRL+F','PAGEDOWN','PAGEUP')
      if($key.ToUpperInvariant()-notin$allowed){throw 'Клавиша не входит в разрешённый список.'}
      if($key.ToUpperInvariant() -eq 'ENTER' -and -not $p.confirmed){
        $focused=@($all | Where-Object { try { $_.Current.HasKeyboardFocus } catch { $false } } | Select-Object -First 1)
        $hint=''
        if($focused.Count -gt 0){$hint=(Get-Name $focused[0])+' '+[string]$focused[0].Current.AutomationId+' '+[string]$focused[0].Current.HelpText}
        if([string]$p.args.purpose -ne 'search' -or $hint -notmatch '(?i)search|поиск'){
          @{ok=$false;code='CONFIRMATION_REQUIRED';error='Enter может отправить форму. Для безопасного поиска фокус должен быть на распознанном поисковом поле; иначе требуется подтверждение.'}|ConvertTo-Json -Compress;exit 0
        }
      }
      Assert-TargetWindowForeground 'press_key'
      $map=@{'ENTER'='{ENTER}';'TAB'='{TAB}';'ESC'='{ESC}';'ESCAPE'='{ESC}';'UP'='{UP}';'DOWN'='{DOWN}';'LEFT'='{LEFT}';'RIGHT'='{RIGHT}';'SPACE'=' ';'CTRL+A'='^a';'CTRL+L'='^l';'CTRL+F'='^f';'PAGEDOWN'='{PGDN}';'PAGEUP'='{PGUP}'}
      [System.Windows.Forms.SendKeys]::SendWait($map[$key.ToUpperInvariant()])
      Assert-TargetWindowForeground 'press_key post-action'
      @{ok=$false;code='KEY_DISPATCH_UNVERIFIED';dispatchAttempted=$true;verified=$false;key=$key;error="Клавиша $key передана в активное окно Edge, но изменение страницы не подтверждено. Не повторяй клавишу; сначала получи новый снимок UIA и сравни состояние."}|ConvertTo-Json -Compress
    }
    'scroll' {
      Assert-TargetWindowForeground 'scroll'
      $direction=[string]$p.args.direction;if($direction-notin@('up','down')){throw 'Направление должно быть up или down.'}
      $docs=@($all|Where-Object{(Get-Type $_)-eq'ControlType.Document'-and-not $_.Current.IsOffscreen})
      $done=$false
      foreach($doc in $docs){try{$sp=$doc.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern);if($sp.Current.VerticallyScrollable){$amount=if($direction-eq'down'){[System.Windows.Automation.ScrollAmount]::LargeIncrement}else{[System.Windows.Automation.ScrollAmount]::LargeDecrement};$sp.Scroll($amount,[System.Windows.Automation.ScrollAmount]::NoAmount);$done=$true;break}}catch{}}
      if(-not$done){Assert-TargetWindowForeground 'scroll fallback';$send=if($direction-eq'down'){'{PGDN}'}else{'{PGUP}'};[System.Windows.Forms.SendKeys]::SendWait($send)}
      Assert-TargetWindowForeground 'scroll post-action'
      @{ok=$false;code='SCROLL_DISPATCH_UNVERIFIED';dispatchAttempted=$true;verified=$false;direction=$direction;error='Прокрутка отправлена, но изменение видимой области не подтверждено. Получи новый снимок страницы; не повторяй действие автоматически.'}|ConvertTo-Json -Compress
    }
    default {throw 'Неизвестное действие UI Automation.'}
  }
} catch {
  $message=$_.Exception.Message
  $code='UIA_ACTION_FAILED'
  if($message -match 'UIA_WINDOW_IDENTITY_NOT_FOUND'){$code='UIA_WINDOW_IDENTITY_NOT_FOUND'}
  elseif($message -match 'UIA_WINDOW_TITLE_NOT_FOUND|Окно Edge.*не найдено однозначно|Не найдено видимое окно Microsoft Edge'){$code='UIA_WINDOW_NOT_FOUND'}
  elseif($message -match 'UIA_WINDOW_INDEX_INVALID'){$code='UIA_WINDOW_INDEX_INVALID'}
  elseif($message -match 'UIA_WINDOW_AMBIGUOUS'){$code='UIA_WINDOW_AMBIGUOUS'}
  elseif($message -match 'TARGET_WINDOW_NOT_FOREGROUND'){$code='TARGET_WINDOW_NOT_FOREGROUND'}
  elseif($message -match 'UIA_ELEMENT_STALE'){$code='UIA_ELEMENT_STALE'}
  @{ok=$false;code=$code;error=$message;details=@{action=[string]$p.action;windowTitle=[string]$p.args.windowTitle;processId=$p.args.processId;windowHwnd=[string]$p.args.windowHwnd}}|ConvertTo-Json -Depth 5 -Compress
}
