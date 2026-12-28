param([Parameter(Mandatory=$true)][string]$PayloadBase64)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName System.Windows.Forms
  $p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64))|ConvertFrom-Json
  $root=[System.Windows.Automation.AutomationElement]::RootElement
  $edgeIds=New-Object 'System.Collections.Generic.HashSet[int]'
  Get-Process -Name msedge -ErrorAction SilentlyContinue|ForEach-Object{[void]$edgeIds.Add([int]$_.Id)}
  $windows=New-Object System.Collections.Generic.List[object]
  $top=$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
  foreach($w in $top){try{$procId=[int]$w.Current.ProcessId;if($edgeIds.Contains($procId) -and -not $w.Current.IsOffscreen){$windows.Add([pscustomobject]@{Element=$w;Pid=$procId;Title=[string]$w.Current.Name;Hwnd=[IntPtr]$w.Current.NativeWindowHandle})}}catch{}}
  if($windows.Count -eq 0){throw 'Не найдено видимое окно Microsoft Edge. Открой Edge и повтори команду.'}
  $wanted=[string]$p.args.windowTitle
  $window=$null
  if($wanted){$matches=@($windows|Where-Object{$_.Title.IndexOf($wanted,[StringComparison]::OrdinalIgnoreCase)-ge 0});if($matches.Count -ne 1){throw "Окно Edge по фрагменту '$wanted' не найдено однозначно."};$window=$matches[0]}
  else{$window=$windows[0]}
  $desc=$window.Element.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $all=New-Object System.Collections.Generic.List[object]
  for($i=0;$i-lt$desc.Count;$i++){try{$all.Add($desc.Item($i))}catch{}}
  function Get-Value($el){try{$v=$el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern);return [string]$v.Current.Value}catch{return ''}}
  function Get-Name($el){try{return ([string]$el.Current.Name -replace '\s+',' ').Trim()}catch{return ''}}
  function Get-Type($el){try{return [string]$el.Current.ControlType.ProgrammaticName}catch{return ''}}
  function Get-Tabs(){ $list=New-Object System.Collections.Generic.List[object];$idx=0;foreach($el in $all){try{if((Get-Type $el)-eq 'ControlType.TabItem'){$list.Add([pscustomobject]@{index=$idx;title=(Get-Name $el);selected=[bool]$el.Current.IsKeyboardFocusable -and ((Get-Name $el)-eq (Get-Name $el));enabled=[bool]$el.Current.IsEnabled});$idx++}}catch{}};return @($list.ToArray()) }
  function Focus-Window(){try{$shell=New-Object -ComObject WScript.Shell;$null=$shell.AppActivate($window.Title)}catch{}}
  switch([string]$p.action){
    'list_tabs' {
      $tabs=New-Object System.Collections.Generic.List[object];$windex=0
      $windowInfo=New-Object System.Collections.Generic.List[object]
      foreach($w in $windows){
        $items=$w.Element.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        $n=0;$activeUrl=''
        for($i=0;$i -lt $items.Count;$i++){try{$e=$items.Item($i);if($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and $e.Current.AutomationId -eq 'addressEditBox'){$activeUrl=Get-Value $e;break}}catch{}}
        for($i=0;$i -lt $items.Count;$i++){try{$e=$items.Item($i);if($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::TabItem){$sel=$false;try{$sp=$e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern);$sel=[bool]$sp.Current.IsSelected}catch{};$tabs.Add([pscustomobject]@{windowIndex=$windex;windowTitle=$w.Title;processId=$w.Pid;tabIndex=$n;title=(Get-Name $e);selected=$sel;enabled=[bool]$e.Current.IsEnabled});$n++}}catch{}}
        $windowInfo.Add([pscustomobject]@{title=$w.Title;processId=$w.Pid;activeUrl=$activeUrl});$windex++
      }
      @{ok=$true;windows=@($windowInfo.ToArray());tabs=@($tabs.ToArray());message='Список вкладок Edge получен через Windows UI Automation; URL доступен для активной вкладки каждого окна.'}|ConvertTo-Json -Depth 6 -Compress
    }
    'switch_tab' {
      $tabs=@($all|Where-Object{(Get-Type $_)-eq'ControlType.TabItem'})
      $title=[string]$p.args.tabTitle;$idx=-1
      if($title){$hits=@($tabs|Where-Object{(Get-Name $_).IndexOf($title,[StringComparison]::OrdinalIgnoreCase)-ge 0});if($hits.Count-ne 1){throw "Вкладка '$title' не найдена однозначно."};$tab=$hits[0]}
      else{if($null -eq $p.args.tabIndex){throw 'Укажи tabTitle или tabIndex из списка вкладок.'};$idx=[int]$p.args.tabIndex;if($idx -lt 0 -or $idx -ge $tabs.Count){throw 'Укажи действующий tabIndex из списка вкладок.'};$tab=$tabs[$idx]}
      try{$sel=$tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern);$sel.Select()}catch{try{$inv=$tab.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$inv.Invoke()}catch{throw 'Windows UI Automation не смог переключить эту вкладку.'}}
      Start-Sleep -Milliseconds 350
      @{ok=$true;title=(Get-Name $tab);message='Переключение вкладки выполнено через UI Automation.'}|ConvertTo-Json -Compress
    }
    'snapshot' {
      $q=[string]$p.args.query;$out=New-Object System.Collections.Generic.List[object]
      foreach($el in $all){try{$type=Get-Type $el;$name=Get-Name $el;if($el.Current.IsOffscreen-or-not $el.Current.IsEnabled){continue};if($type-notin @('ControlType.Button','ControlType.Hyperlink','ControlType.Edit','ControlType.CheckBox','ControlType.RadioButton','ControlType.ComboBox','ControlType.TabItem','ControlType.ListItem','ControlType.MenuItem','ControlType.Document')){continue};if($q -and $name.IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -lt 0 -and ([string]$el.Current.AutomationId).IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -lt 0 -and ([string]$el.Current.HelpText).IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -lt 0){continue};$val=Get-Value $el;$r=$el.Current.BoundingRectangle;$out.Add([pscustomobject]@{name=$name;controlType=$type;automationId=[string]$el.Current.AutomationId;helpText=[string]$el.Current.HelpText;value=$val;enabled=[bool]$el.Current.IsEnabled;bounds=@([int]$r.X,[int]$r.Y,[int]$r.Width,[int]$r.Height)}) ;if($out.Count-ge 180){break}}catch{}}
      @{ok=$true;windowTitle=$window.Title;count=$out.Count;controls=@($out.ToArray());message='Элементы интерфейса страницы прочитаны через UI Automation.'}|ConvertTo-Json -Depth 6 -Compress
    }
    'click' {
      $q=[string]$p.args.text;if(-not$q-or$q.Length-gt160){throw 'Укажи подпись элемента (до 160 символов).'}
      $typeFilter=[string]$p.args.controlType
      $hits=@($all|Where-Object{try{$name=Get-Name $_;$type=Get-Type $_;$aid=[string]$_.Current.AutomationId;$help=[string]$_.Current.HelpText;(-not $_.Current.IsOffscreen) -and $_.Current.IsEnabled -and (($name.IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($aid.IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($help.IndexOf($q,[StringComparison]::OrdinalIgnoreCase) -ge 0)) -and (-not $typeFilter -or $type -like ('*'+$typeFilter+'*'))}catch{$false}})
      if($hits.Count-ne 1){throw "Элемент '$q' найден не однозначно (совпадений: $($hits.Count)). Сначала вызови get_browser_controls с фильтром."}
      $el=$hits[0];$label=Get-Name $el
      $risky='(отправ|опубликов|публикац|удал|купить|оплат|плат[её]ж|заказ|оформ|отклик|подпис|лайк|сохран|добав|корзин|регист|войти|вход|авторизац|submit|send|publish|delete|remove|buy|pay|checkout|order|purchase|apply|subscribe|like|save|add|cart|register|login|sign\s?in|follow|invite|share)'
      if($label -match $risky -and -not $p.confirmed){@{ok=$false;code='CONFIRMATION_REQUIRED';error="Нажатие '$label' может выполнить внешнее действие и требует подтверждения."}|ConvertTo-Json -Compress;exit 0}
      $done=$false
      foreach($pattern in @([System.Windows.Automation.InvokePattern]::Pattern,[System.Windows.Automation.SelectionItemPattern]::Pattern,[System.Windows.Automation.ExpandCollapsePattern]::Pattern)){try{$pat=$el.GetCurrentPattern($pattern);if($pattern-eq[System.Windows.Automation.InvokePattern]::Pattern){$pat.Invoke()}elseif($pattern-eq[System.Windows.Automation.SelectionItemPattern]::Pattern){$pat.Select()}else{$pat.Expand()};$done=$true;break}catch{}}
      if(-not$done){throw 'Для найденного элемента нет доступного Invoke/SelectionItem/ExpandCollapse pattern.'}
      @{ok=$true;label=$label;controlType=(Get-Type $el);message="Нажат элемент '$label' через Windows UI Automation."}|ConvertTo-Json -Compress
    }
    'type' {
      $q=[string]$p.args.field;$value=[string]$p.args.text
      if(-not$q-or$value.Length-gt12000){throw 'Поле обязательно; текст не должен превышать 12000 символов.'}
      $hits=@($all|Where-Object{try{$type=Get-Type $_;$name=Get-Name $_;$aid=[string]$_.Current.AutomationId;($type -eq 'ControlType.Edit') -and (-not $_.Current.IsOffscreen) -and $_.Current.IsEnabled -and (-not $_.Current.IsPassword)-and(($name.IndexOf($q,[StringComparison]::OrdinalIgnoreCase)-ge 0)-or($aid.IndexOf($q,[StringComparison]::OrdinalIgnoreCase)-ge 0))}catch{$false}})
      if($hits.Count-ne 1){throw "Поле '$q' не найдено однозначно (совпадений: $($hits.Count))."}
      $el=$hits[0];try{$pat=$el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern);if($pat.Current.IsReadOnly){throw 'Поле только для чтения.'};$pat.SetValue($value);$read=[string]$pat.Current.Value;if($read-ne$value){throw 'Проверка введённого текста не пройдена.'}}catch{throw "Не удалось ввести текст через UI Automation: $($_.Exception.Message)"}
      @{ok=$true;field=(Get-Name $el);verified=$true;value=$read;message='Текст введён и проверен чтением обратно.'}|ConvertTo-Json -Depth 4 -Compress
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
      Focus-Window
      $map=@{'ENTER'='{ENTER}';'TAB'='{TAB}';'ESC'='{ESC}';'ESCAPE'='{ESC}';'UP'='{UP}';'DOWN'='{DOWN}';'LEFT'='{LEFT}';'RIGHT'='{RIGHT}';'SPACE'=' ';'CTRL+A'='^a';'CTRL+L'='^l';'CTRL+F'='^f';'PAGEDOWN'='{PGDN}';'PAGEUP'='{PGUP}'}
      [System.Windows.Forms.SendKeys]::SendWait($map[$key.ToUpperInvariant()])
      @{ok=$true;key=$key;message='Клавиша отправлена активному окну Edge.'}|ConvertTo-Json -Compress
    }
    'scroll' {
      $direction=[string]$p.args.direction;if($direction-notin@('up','down')){throw 'Направление должно быть up или down.'}
      $docs=@($all|Where-Object{(Get-Type $_)-eq'ControlType.Document'-and-not $_.Current.IsOffscreen})
      $done=$false
      foreach($doc in $docs){try{$sp=$doc.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern);if($sp.Current.VerticallyScrollable){$amount=if($direction-eq'down'){[System.Windows.Automation.ScrollAmount]::LargeIncrement}else{[System.Windows.Automation.ScrollAmount]::LargeDecrement};$sp.Scroll($amount,[System.Windows.Automation.ScrollAmount]::NoAmount);$done=$true;break}}catch{}}
      if(-not$done){Focus-Window;$send=if($direction-eq'down'){'{PGDN}'}else{'{PGUP}'};[System.Windows.Forms.SendKeys]::SendWait($send)}
      @{ok=$true;direction=$direction;message='Прокрутка страницы выполнена.'}|ConvertTo-Json -Compress
    }
    default {throw 'Неизвестное действие UI Automation.'}
  }
} catch {
  @{ok=$false;error=$_.Exception.Message}|ConvertTo-Json -Compress
}
