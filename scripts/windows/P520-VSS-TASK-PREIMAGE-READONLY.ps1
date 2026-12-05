# P520 read-only original Task Scheduler preimage discovery in EXISTING VSS snapshots.
# Does not mount snapshots, write a file, modify tasks, start services, or touch tokens.
# Run on the physical P520 as the authorized Windows owner. -SelfTest uses no OS state.
[CmdletBinding()]
param([switch]$SelfTest)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$taskName = 'KMJ-CodeBridge-Supervisor-P520'
$revision = 'b652b29beafb9b14e42b0078bfb9571fef5b3271'
$devicePrefix = '\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy'
function Mark([string]$name, [string]$value) {
  Write-Output ($name + '=' + $value)
}
function Is-ApprovedShadowDevice([string]$device) {
  if (-not $device.StartsWith($devicePrefix, [StringComparison]::OrdinalIgnoreCase)) {
    return $false
  }
  $tail = $device.Substring($devicePrefix.Length)
  return $tail -cmatch '^[1-9][0-9]*\\?$'
}
function Node-Text([System.Xml.XmlNode]$node, [string]$xpath) {
  if ($null -eq $node) { return '' }
  # A preimage field must have exactly one scalar value. Selecting the first
  # match would silently accept conflicting or nested XML values.
  $children = $node.SelectNodes($xpath)
  if ($children.Count -ne 1) { return '' }
  if ($children[0].SelectNodes('./*').Count -ne 0) { return '' }
  return [string]$children[0].InnerText
}
# Reject hidden additional scalar fields, duplicate XML values and nested
# elements before evaluating task authority. This is read-only screening.
function Exact-ScalarFields([System.Xml.XmlNode]$node, [string[]]$expected) {
  if ($null -eq $node) { return $false }
  $children = $node.SelectNodes('./*')
  if ($children.Count -ne $expected.Count) { return $false }
  foreach ($child in $children) {
    if ($expected -cnotcontains $child.LocalName -or
        $child.Attributes.Count -ne 0 -or
        $child.SelectNodes('./*').Count -ne 0) { return $false }
  }
  foreach ($name in $expected) {
    if ($node.SelectNodes("*[local-name()='" + $name + "']").Count -ne 1) {
      return $false
    }
  }
  return $true
}
function Read-SnapshotXml([string]$file) {
  # FileStream goes directly through the Win32 extended-length path. It avoids
  # PowerShell provider conversion of \\?\GLOBALROOT snapshot device paths.
  $stream = [System.IO.File]::Open(
    $file, [System.IO.FileMode]::Open,
    [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
  try {
    if ($stream.Length -lt 40 -or $stream.Length -gt 131072) {
      throw [System.IO.InvalidDataException]::new('TASK_XML_SIZE_UNSAFE')
    }
    $settings = New-Object System.Xml.XmlReaderSettings
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $reader = [System.Xml.XmlReader]::Create($stream, $settings)
    try {
      $doc = New-Object System.Xml.XmlDocument
      $doc.XmlResolver = $null
      $doc.Load($reader)
      return $doc
    } finally { $reader.Dispose() }
  } finally { $stream.Dispose() }
}
function Resolve-IdentitySid([string]$identity) {
  if ([string]::IsNullOrWhiteSpace($identity)) { throw 'EMPTY_IDENTITY' }
  if ($identity -match '^S-\d+-') {
    return ([System.Security.Principal.SecurityIdentifier]::new($identity)).Value
  }
  return ([System.Security.Principal.NTAccount]::new($identity)).Translate(
    [System.Security.Principal.SecurityIdentifier]).Value
}
function Classify-TaskXml(
  [System.Xml.XmlDocument]$xml,
  [string]$root,
  [string]$testOwnerSid = ''
) {
  $task = $xml.SelectSingleNode("/*[local-name()='Task']")
  if ($null -eq $task) { return 'NOT_TASK_XML' }
  $taskNamespace = 'http://schemas.microsoft.com/windows/2004/02/mit/task'
  if ($task.NamespaceURI -cne $taskNamespace) { return 'TASK_NAMESPACE_DIFFERENT' }
  foreach ($element in $task.SelectNodes('.//*')) {
    if ($element.NamespaceURI -cne $taskNamespace) { return 'TASK_NAMESPACE_DIFFERENT' }
  }
  # Require one of each section used for classification, even if a second
  # section is empty. This is screening only, never schema/custody attestation.
  foreach ($section in @('RegistrationInfo', 'Actions', 'Principals', 'Triggers', 'Settings')) {
    $sections = $task.SelectNodes("*[local-name()='" + $section + "']")
    if ($sections.Count -ne 1) { return 'TASK_SECTION_COUNT_DIFFERENT' }
  }
  $uri = Node-Text $task "*[local-name()='RegistrationInfo']/*[local-name()='URI']"
  if ($uri -cne ('\' + $taskName)) { return 'TASK_URI_DIFFERENT' }

  $actions = $task.SelectNodes("*[local-name()='Actions']/*")
  if ($actions.Count -ne 1 -or $actions[0].LocalName -cne 'Exec') {
    return 'ACTION_COUNT_DIFFERENT'
  }
  if (-not (Exact-ScalarFields $actions[0] @('Command', 'Arguments', 'WorkingDirectory'))) {
    return 'ACTION_FIELDS_DIFFERENT'
  }
  $exe = Node-Text $actions[0] "*[local-name()='Command']"
  $args = Node-Text $actions[0] "*[local-name()='Arguments']"
  $workDir = Node-Text $actions[0] "*[local-name()='WorkingDirectory']"
  $release = Join-Path $root ('releases\' + $revision)
  $cli = Join-Path $release 'src\cli.js'
  $cfg = Join-Path $root 'supervisor.json'
  $expectedArgs = '"' + $cli + '" windows-supervisor "' + $cfg + '"'
  if ([System.IO.Path]::GetFileName($exe) -ine 'node.exe' -or
      $args -cne $expectedArgs -or
      -not [string]::Equals($workDir, $release, [StringComparison]::OrdinalIgnoreCase)) {
    return 'ACTION_BINDING_DIFFERENT'
  }

  $principals = $task.SelectNodes("*[local-name()='Principals']/*")
  if ($principals.Count -ne 1 -or $principals[0].LocalName -cne 'Principal') {
    return 'PRINCIPAL_COUNT_DIFFERENT'
  }
  $p = $principals[0]
  if (-not (Exact-ScalarFields $p @('UserId', 'LogonType', 'RunLevel'))) {
    return 'PRINCIPAL_FIELDS_DIFFERENT'
  }
  # Actions/Principal ids are a binding, not arbitrary descriptive metadata.
  # A conflicting Context can select a different execution identity even
  # when the visible UserId and RunLevel appear correct.
  $actionNode = $task.SelectSingleNode("*[local-name()='Actions']")
  $context = $actionNode.Attributes.GetNamedItem('Context')
  $principalId = $p.Attributes.GetNamedItem('id')
  if ($p.Attributes.Count -gt 1 -or
      ($p.Attributes.Count -eq 1 -and
        ($null -eq $principalId -or [string]::IsNullOrWhiteSpace($principalId.Value)))) {
    return 'PRINCIPAL_ID_DIFFERENT'
  }
  if ($actionNode.Attributes.Count -gt 1 -or
      ($actionNode.Attributes.Count -eq 1 -and $null -eq $context) -or
      ($null -ne $context -and
        ($null -eq $principalId -or
         [string]::IsNullOrWhiteSpace($context.Value) -or
         $context.Value -cne $principalId.Value))) {
    return 'ACTION_CONTEXT_DIFFERENT'
  }
  $logon = Node-Text $p "*[local-name()='LogonType']"
  $runLevel = Node-Text $p "*[local-name()='RunLevel']"
  $userId = Node-Text $p "*[local-name()='UserId']"
  if ($runLevel -cne 'LeastPrivilege') { return 'PRINCIPAL_RUNLEVEL_NOT_LIMITED' }
  if ($logon -cnotin @('S4U', 'InteractiveToken')) {
    return 'PRINCIPAL_LOGON_UNRECOGNIZED'
  }
  if ([string]::IsNullOrWhiteSpace($userId)) { return 'PRINCIPAL_USER_MISSING' }

  # Never display an account/SID or task XML. An optional synthetic SID is used
  # ONLY by the in-memory -SelfTest; physical scans bind to the current Windows owner.
  try {
    $ownerSid = if ([string]::IsNullOrEmpty($testOwnerSid)) {
      [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    } else { $testOwnerSid }
    if ((Resolve-IdentitySid $userId) -cne $ownerSid) {
      return 'PRINCIPAL_OWNER_DIFFERENT'
    }
  } catch { return 'PRINCIPAL_OWNER_NOT_VERIFIED' }

  $triggers = $task.SelectNodes("*[local-name()='Triggers']/*")
  if ($triggers.Count -ne 1) { return 'TRIGGER_COUNT_DIFFERENT' }
  if ($logon -ceq 'S4U') {
    if ($triggers[0].LocalName -cne 'BootTrigger') {
      return 'S4U_TRIGGER_POLICY_DIFFERENT'
    }
  } else {
    if ($triggers[0].LocalName -cne 'LogonTrigger') {
      return 'INTERACTIVE_TRIGGER_POLICY_DIFFERENT'
    }
    $triggerUser = Node-Text $triggers[0] "*[local-name()='UserId']"
    if ([string]::IsNullOrWhiteSpace($triggerUser)) {
      return 'INTERACTIVE_TRIGGER_USER_MISSING'
    }
    try {
      if ((Resolve-IdentitySid $triggerUser) -cne $ownerSid) {
        return 'INTERACTIVE_TRIGGER_OWNER_DIFFERENT'
      }
    } catch { return 'INTERACTIVE_TRIGGER_OWNER_NOT_VERIFIED' }
  }
  $enabled = Node-Text $task "*[local-name()='Settings']/*[local-name()='Enabled']"
  if ($enabled -cne 'false') { return 'TASK_NOT_DISABLED' }
  # Neither XML presence nor a matching principal proves original task custody
  # or release signature. No apply/restore path exists in this inspector.
  if ($logon -ceq 'InteractiveToken') {
    return 'INTERACTIVE_OWNER_CANDIDATE_UNATTESTED'
  }
  return 'S4U_OWNER_CANDIDATE_UNATTESTED'
}

if ($SelfTest) {
  $ok = (Is-ApprovedShadowDevice ($devicePrefix + '1')) -and
        (Is-ApprovedShadowDevice ($devicePrefix + '123')) -and
        -not (Is-ApprovedShadowDevice ($devicePrefix + '..\x')) -and
        -not (Is-ApprovedShadowDevice '\\server\share') -and
        -not (Is-ApprovedShadowDevice ($devicePrefix + '2\Windows'))

  # Pure in-memory fixtures: no system accounts, files or snapshots are read.
  $fixtureRoot = 'C:\ProgramData\KMJ-CodeBridge\P520'
  $fixtureOwner = 'S-1-5-18'
  function New-PolicyFixture(
    [string]$logon, [string]$trigger, [string]$runLevel,
    [string]$user = 'S-1-5-18', [string]$triggerUser = 'S-1-5-18',
    [string]$enabled = 'false'
  ) {
    $release = Join-Path $fixtureRoot ('releases\' + $revision)
    $cli = Join-Path $release 'src\cli.js'
    $config = Join-Path $fixtureRoot 'supervisor.json'
    $args = [System.Security.SecurityElement]::Escape(
      ('"' + $cli + '" windows-supervisor "' + $config + '"'))
    $xml = [xml]@"
<Task xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><URI>\$taskName</URI></RegistrationInfo>
  <Principals><Principal>
    <UserId>$user</UserId><LogonType>$logon</LogonType>
    <RunLevel>$runLevel</RunLevel>
  </Principal></Principals>
  <Triggers><$trigger><UserId>$triggerUser</UserId></$trigger></Triggers>
  <Actions><Exec>
    <Command>C:\Program Files\nodejs\node.exe</Command>
    <Arguments>$args</Arguments><WorkingDirectory>$release</WorkingDirectory>
  </Exec></Actions>
  <Settings><Enabled>$enabled</Enabled></Settings>
</Task>
"@
    return $xml
  }
  $validS4U = New-PolicyFixture 'S4U' 'BootTrigger' 'LeastPrivilege'
  $validInteractive = New-PolicyFixture 'InteractiveToken' 'LogonTrigger' 'LeastPrivilege'
  $wrongLogon = New-PolicyFixture 'Password' 'BootTrigger' 'LeastPrivilege'
  $wrongLevel = New-PolicyFixture 'InteractiveToken' 'LogonTrigger' 'HighestAvailable'
  $wrongTrigger = New-PolicyFixture 'InteractiveToken' 'BootTrigger' 'LeastPrivilege'
  $wrongOwner = New-PolicyFixture 'S4U' 'BootTrigger' 'LeastPrivilege' 'S-1-5-32-544'
  $wrongTriggerOwner = New-PolicyFixture 'InteractiveToken' 'LogonTrigger' 'LeastPrivilege' 'S-1-5-18' 'S-1-5-32-544'
  $enabledTask = New-PolicyFixture 'S4U' 'BootTrigger' 'LeastPrivilege' 'S-1-5-18' 'S-1-5-18' 'true'
  # Deliberately malformed in-memory XML must not be counted as a candidate.
  $validXml = $validS4U.OuterXml
  $extraAction = [xml]($validXml.Replace('</Actions>', '<ComHandler /></Actions>'))
  $extraPrincipal = [xml]($validXml.Replace('</Principals>', '<Unexpected /></Principals>'))
  $duplicateSection = [xml]($validXml.Replace('</Settings>', '</Settings><Settings />'))
  $duplicateEnabled = [xml]($validXml.Replace('</Enabled>', '</Enabled><Enabled>true</Enabled>'))
  $duplicateCommand = [xml]($validXml.Replace('</Command>', '</Command><Command>other.exe</Command>'))
  $extraActionField = [xml]($validXml.Replace('</Command>', '</Command><Other>unsafe</Other>'))
  $extraPrincipalField = [xml]($validXml.Replace('</RunLevel>', '</RunLevel><GroupId>unsafe</GroupId>'))
  $extraActionAttr = [xml]($validXml.Replace('<Actions>', '<Actions Unsafe="true">'))
  $extraPrincipalAttr = [xml]($validXml.Replace('<Principal>', '<Principal Unsafe="true">'))
  $validContext = [xml]($validXml.Replace('<Principal>', '<Principal id="Author">').Replace(
    '<Actions>', '<Actions Context="Author">'))
  $wrongContext = [xml]($validContext.OuterXml.Replace('Context="Author"', 'Context="Other"'))
  $nestedEnabled = [xml]($validXml.Replace('<Enabled>false</Enabled>', '<Enabled><Nested>false</Nested></Enabled>'))
  $foreignNamespace = [xml]($validXml.Replace('<Enabled>false</Enabled>', '<Enabled xmlns="urn:unexpected">false</Enabled>'))
  $ok = $ok -and
        (Classify-TaskXml $extraAction $fixtureRoot $fixtureOwner) -ceq
          'ACTION_COUNT_DIFFERENT' -and
        (Classify-TaskXml $extraPrincipal $fixtureRoot $fixtureOwner) -ceq
          'PRINCIPAL_COUNT_DIFFERENT' -and
        (Classify-TaskXml $duplicateSection $fixtureRoot $fixtureOwner) -ceq
          'TASK_SECTION_COUNT_DIFFERENT' -and
        (Classify-TaskXml $duplicateEnabled $fixtureRoot $fixtureOwner) -ceq
          'TASK_NOT_DISABLED' -and
        (Classify-TaskXml $duplicateCommand $fixtureRoot $fixtureOwner) -ceq
          'ACTION_FIELDS_DIFFERENT' -and
        (Classify-TaskXml $extraActionField $fixtureRoot $fixtureOwner) -ceq
          'ACTION_FIELDS_DIFFERENT' -and
        (Classify-TaskXml $extraPrincipalField $fixtureRoot $fixtureOwner) -ceq
          'PRINCIPAL_FIELDS_DIFFERENT' -and
        (Classify-TaskXml $extraActionAttr $fixtureRoot $fixtureOwner) -ceq
          'ACTION_CONTEXT_DIFFERENT' -and
        (Classify-TaskXml $extraPrincipalAttr $fixtureRoot $fixtureOwner) -ceq
          'PRINCIPAL_ID_DIFFERENT' -and
        (Classify-TaskXml $validContext $fixtureRoot $fixtureOwner) -ceq
          'S4U_OWNER_CANDIDATE_UNATTESTED' -and
        (Classify-TaskXml $wrongContext $fixtureRoot $fixtureOwner) -ceq
          'ACTION_CONTEXT_DIFFERENT' -and
        (Classify-TaskXml $nestedEnabled $fixtureRoot $fixtureOwner) -ceq
          'TASK_NOT_DISABLED' -and
        (Classify-TaskXml $foreignNamespace $fixtureRoot $fixtureOwner) -ceq
          'TASK_NAMESPACE_DIFFERENT' -and
        (Classify-TaskXml $validS4U $fixtureRoot $fixtureOwner) -ceq
          'S4U_OWNER_CANDIDATE_UNATTESTED' -and
        (Classify-TaskXml $validInteractive $fixtureRoot $fixtureOwner) -ceq
          'INTERACTIVE_OWNER_CANDIDATE_UNATTESTED' -and
        (Classify-TaskXml $wrongLogon $fixtureRoot $fixtureOwner) -ceq
          'PRINCIPAL_LOGON_UNRECOGNIZED' -and
        (Classify-TaskXml $wrongLevel $fixtureRoot $fixtureOwner) -ceq
          'PRINCIPAL_RUNLEVEL_NOT_LIMITED' -and
        (Classify-TaskXml $wrongTrigger $fixtureRoot $fixtureOwner) -ceq
          'INTERACTIVE_TRIGGER_POLICY_DIFFERENT' -and
        (Classify-TaskXml $wrongOwner $fixtureRoot $fixtureOwner) -ceq
          'PRINCIPAL_OWNER_DIFFERENT' -and
        (Classify-TaskXml $wrongTriggerOwner $fixtureRoot $fixtureOwner) -ceq
          'INTERACTIVE_TRIGGER_OWNER_DIFFERENT' -and
        (Classify-TaskXml $enabledTask $fixtureRoot $fixtureOwner) -ceq
          'TASK_NOT_DISABLED'
  Mark 'P520_VSS_SELFTEST' $(if ($ok) { 'PASS' } else { 'FAIL' })
  if (-not $ok) { exit 2 }
  exit 0
}

try {
  if ($env:OS -cne 'Windows_NT' -or
      $env:COMPUTERNAME -ine 'DESKTOP-5FVJMET') { throw 'WRONG_DEVICE' }
  $drive = [string]$env:SystemDrive
  if ($drive -notmatch '^[A-Za-z]:$') { throw 'SYSTEM_DRIVE_INVALID' }
  $root = Join-Path $env:ProgramData 'KMJ-CodeBridge\P520'
  if (-not (Test-Path -LiteralPath (Join-Path $root 'supervisor.json') -PathType Leaf)) {
    throw 'EXISTING_CONFIG_MISSING'
  }
  $volume = Get-CimInstance Win32_Volume -Filter "DriveLetter='$drive'" -ErrorAction Stop
  if ($null -eq $volume) { throw 'SYSTEM_VOLUME_UNAVAILABLE' }
  $copies = @(Get-CimInstance Win32_ShadowCopy -ErrorAction Stop |
    Where-Object { $_.VolumeName -eq $volume.DeviceID } |
    Sort-Object InstallDate)
  Mark 'P520_SHADOW_COPIES' ([string]$copies.Count)
  if ($copies.Count -gt 16) { throw 'SNAPSHOT_INVENTORY_TOO_LARGE' }
  $found = 0
  for ($i = 0; $i -lt $copies.Count; $i++) {
    $status = 'UNAVAILABLE'
    $copy = $copies[$i]
    try {
      $device = [string]$copy.DeviceObject
      if (-not (Is-ApprovedShadowDevice $device)) {
        $status = 'DEVICE_IDENTITY_INVALID'
      } else {
        $file = $device.TrimEnd([char]'\') +
          '\Windows\System32\Tasks\' + $taskName
        $doc = Read-SnapshotXml $file
        $status = Classify-TaskXml $doc $root
      }
    } catch [System.IO.FileNotFoundException] {
      $status = 'NOT_FOUND'
    } catch [System.IO.DirectoryNotFoundException] {
      $status = 'NOT_FOUND_OR_UNAVAILABLE'
    } catch [System.UnauthorizedAccessException] {
      $status = 'ACCESS_DENIED'
    } catch {
      # Do not reveal the exception message, which can contain sensitive paths.
      $status = 'READ_OR_XML_UNAVAILABLE'
    }
    if ($status -cin @('INTERACTIVE_OWNER_CANDIDATE_UNATTESTED', 'S4U_OWNER_CANDIDATE_UNATTESTED')) { $found++ }
    Mark ('P520_SHADOW_' + ($i + 1)) $status
  }
  Mark 'P520_ORIGINAL_TASK_CANDIDATES' ([string]$found)
  Mark 'P520_RUNTIME_SIGNATURE' 'NOT_VERIFIED'
  Mark 'P520_RESTORE_ELIGIBLE' 'FALSE'
  Mark 'P520_AGENT_MUTATION' 'NONE'
} catch {
  Mark 'P520_VSS_CHECK' 'BLOCKED'
  Mark 'P520_ERROR_CLASS' $(if ($_.Exception.Message -match '^[A-Z][A-Z0-9_]{4,79}$') {
    $_.Exception.Message
  } else { $_.Exception.GetType().Name })
  Mark 'P520_RESTORE_ELIGIBLE' 'FALSE'
  Mark 'P520_AGENT_MUTATION' 'NONE'
  exit 2
}
