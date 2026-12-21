param([Parameter(Mandatory=$true)][string]$HelperPath, [switch]$VerifyDesktop)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class ClipboardSequence {
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
}
'@
$helper = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($HelperPath))
$helper.GetType('SelectionHelper.NativeMethods', $true).GetMethod('EnablePerMonitorDpiAwareness').Invoke($null, @())
$flags = [Reflection.BindingFlags]'Public,NonPublic,Instance'
$intent = $helper.GetType('SelectionHelper.CaptureIntent', $true)
if ('ExtractText' -notin [Enum]::GetNames($intent)) {
    throw 'Screenshot capture has no ExtractText action.'
}

function Field($target, $name) {
    $target.GetType().GetField($name, $flags)
}
function Set-Field($target, $name, $value) {
    (Field $target $name).SetValue($target, $value)
}
function Wait-Ui($until) {
    $end = [DateTime]::UtcNow.AddSeconds(8)
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $until) { return }
        Start-Sleep -Milliseconds 15
    } while ([DateTime]::UtcNow -lt $end)
    throw 'Timed out waiting for the native UI.'
}

$snap = [Activator]::CreateInstance($helper.GetType('SelectionHelper.FrozenDesktopSnapshot'), $true)
$bitmap = [Drawing.Bitmap]::new(560, 340)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$font = [Drawing.Font]::new('Segoe UI', 24, [Drawing.FontStyle]::Bold)
try {
    $graphics.Clear([Drawing.Color]::White)
    $graphics.DrawString('EXTRACT SAMPLE 123', $font, [Drawing.Brushes]::Black, 18, 28)
    $graphics.DrawString('OUTSIDE REGION', $font, [Drawing.Brushes]::Black, 18, 200)
} finally {
    $font.Dispose()
    $graphics.Dispose()
}
Set-Field $snap 'VirtualBounds' ([Drawing.Rectangle]::new(0, 0, 560, 340))
Set-Field $snap 'DesktopBitmap' $bitmap

$overlayType = $helper.GetType('SelectionHelper.CaptureOverlayForm', $true)
$cardType = $helper.GetType('SelectionHelper.ResultCardForm', $true)
$hostType = $helper.GetType('SelectionHelper.HelperHost', $true)
$overlay = $overlayType.GetConstructors($flags)[0].Invoke(@($snap, $false, 'dark', $null, [uint32]0, [IntPtr]::Zero, $null, $null, $false, $true))
$card = $null
$timer = $null
$script:result = $null
try {
    $null = $overlay.Handle
    Set-Field $overlay '_selectionRect' ([Drawing.Rectangle]::new(0, 0, 400, 120))
    $finished = $overlayType.GetEvent('SessionFinished')
    $finished.AddEventHandler($overlay, [Management.Automation.LanguagePrimitives]::ConvertTo(
        { param($capture) $script:result = $capture }, $finished.EventHandlerType))
    $popup = (Field $overlay '_extractHover').GetValue($overlay)
    $button = (Field $popup '_actionBtn').GetValue($popup)
    if ($button.Text -ne '提取全文') { throw 'The screenshot hover action is not labeled 提取全文.' }
    if ($VerifyDesktop) {
        $cursor = [Windows.Forms.Cursor]::Position
        try {
            $overlay.Show()
            $overlayType.GetMethod('EnterLockedAdjustPhase', $flags).Invoke($overlay, @())
            $contentOnly = (Field $overlay '_contentOnlyBtn').GetValue($overlay)
            $center = $contentOnly.PointToScreen([Drawing.Point]::new([int]($contentOnly.Width/2), [int]($contentOnly.Height/2)))
            [Windows.Forms.Cursor]::Position = $center
            [Windows.Forms.Control].GetMethod('OnMouseEnter', $flags).Invoke($contentOnly, @([EventArgs]::Empty))
            Wait-Ui { $popup.Visible }
            $target = [Drawing.Point]::new(
                [int]($popup.Left + $popup.Width/2), [int]($popup.Top + $popup.Height/2))
            [Windows.Forms.Cursor]::Position = $target
            for ($i = 0; $i -lt 15; $i++) {
                [Windows.Forms.Application]::DoEvents()
                Start-Sleep -Milliseconds 15
            }
            if (!$popup.Visible) { throw "Hover closed: host=$center; target=$target; actual=$([Windows.Forms.Cursor]::Position); popup=$($popup.Bounds); overlay=$($overlay.Visible); bar=$((Field $overlay '_confirmBar').GetValue($overlay).Visible)" }
            [Windows.Forms.Cursor]::Position = [Drawing.Point]::new(4, 4)
            Wait-Ui { !$popup.Visible }
            'PASS: native hover opens, remains available over its popup and closes when the pointer leaves.'
        } finally {
            [Windows.Forms.Cursor]::Position = $cursor
        }
    }
    [Windows.Forms.Control].GetMethod('OnClick', $flags).Invoke($button, @([EventArgs]::Empty))
    Wait-Ui { $null -ne $script:result }
    if ((Field $script:result 'Intent').GetValue($script:result).ToString() -ne 'ExtractText') {
        throw 'The hover action did not produce an ExtractText capture.'
    }
    $selected = (Field $script:result 'FinalBitmap').GetValue($script:result)
    if ($selected.Width -ne 400 -or $selected.Height -ne 120) { throw 'Extraction changed the capture dimensions.' }

    # Run the production OCR handler without creating a second global mouse/keyboard hook.
    $hostInstance = [Runtime.Serialization.FormatterServices]::GetUninitializedObject($hostType)
    $card = [Activator]::CreateInstance($cardType, @('dark'))
    $timer = [Windows.Forms.Timer]::new()
    $cfg = [Activator]::CreateInstance($helper.GetType('SelectionHelper.HelperConfig'), $true)
    Set-Field $hostInstance '_card' $card
    Set-Field $hostInstance '_config' $cfg
    Set-Field $hostInstance '_focusMonitorTimer' $timer
    Set-Field $hostInstance '_uiCtx' ([Windows.Forms.WindowsFormsSynchronizationContext]::new())
    $run = $hostType.GetMethod('HandleScreenshotTextCapture', $flags)
    $sequenceBefore = [ClipboardSequence]::GetClipboardSequenceNumber()
    $run.Invoke($hostInstance, @($script:result))
    $copy = (Field $card '_copyBtn').GetValue($card)
    $body = (Field $card '_outputBox').GetValue($card)
    Wait-Ui { $copy.Enabled -or (Field $card '_showingErrorText').GetValue($card) }
    if ($body.Text -notmatch 'EXTRACT\s+SAMPLE\s+123' -or $body.Text -match 'OUTSIDE REGION' -or !$copy.Enabled) {
        throw "Unexpected OCR result or disabled copy control: $($body.Text)"
    }
    if ((Field $card '_sourceLabel').GetValue($card).Text -ne '提取全文') {
        throw 'Extraction was presented as translation.'
    }
    if ([ClipboardSequence]::GetClipboardSequenceNumber() -ne $sequenceBefore) {
        throw 'OCR modified the clipboard before the user clicked Copy.'
    }
    if ($VerifyDesktop) {
        $existing = [Windows.Forms.Clipboard]::GetDataObject()
        $formats = if ($existing) { $existing.GetFormats($false) } else { @() }
        $nonText = @($formats | Where-Object {
            $_ -notin 'UnicodeText','Text','OEMText','System.String','Locale',
                'CanIncludeInClipboardHistory','CanUploadToCloudClipboard','ExcludeClipboardContentFromMonitorProcessing'
        })
        if ($nonText.Count -ne 0) { throw 'Clipboard copy test skipped to protect existing non-text data.' }
        $backup = [Windows.Forms.DataObject]::new()
        foreach ($format in $formats) {
            $value = $existing.GetData($format, $false)
            if ($value -is [IO.MemoryStream]) { $value = [IO.MemoryStream]::new($value.ToArray()) }
            if ($null -eq $value) { throw "Clipboard copy test cannot back up $format." }
            $backup.SetData($format, $false, $value)
        }
        $beforeCopy = [ClipboardSequence]::GetClipboardSequenceNumber()
        try {
            [Windows.Forms.Control].GetMethod('OnClick', $flags).Invoke($copy, @([EventArgs]::Empty))
            if ([Windows.Forms.Clipboard]::GetText() -notmatch 'EXTRACT\s+SAMPLE\s+123') {
                throw 'Clicking Copy did not put the OCR result on the system clipboard.'
            }
            'PASS: explicit Copy writes the OCR result as Windows clipboard text.'
        } finally {
            if ([ClipboardSequence]::GetClipboardSequenceNumber() -ne $beforeCopy) {
                if ($formats.Count -eq 0) {
                    [Windows.Forms.Clipboard]::Clear()
                } else {
                    [Windows.Forms.Clipboard]::SetDataObject($backup, $true, 4, 25)
                }
            }
        }
    }
    $blank = [Activator]::CreateInstance($helper.GetType('SelectionHelper.CaptureSessionResult'), $true)
    Set-Field $blank 'SelectionScreenRect' ([Drawing.Rectangle]::new(0, 0, 400, 120))
    $run.Invoke($hostInstance, @($blank))
    if (!(Field $card '_showingErrorText').GetValue($card) -or $copy.Enabled) {
        throw 'Missing image should display a recognition error with copying disabled.'
    }
    'PASS: hover action crops the selected region, local OCR displays its text and enables copying, and missing image shows an error.'

    # A normal Confirm still emits a Save capture and writes the same PNG size.
    $saveOverlay = $overlayType.GetConstructors($flags)[0].Invoke(@($snap, $false, 'dark', $null, [uint32]0, [IntPtr]::Zero, $null, $null, $false, $true))
    $saveDir = [IO.Path]::Combine([IO.Path]::GetDirectoryName($HelperPath), 'screenshot-test-' + [Guid]::NewGuid().ToString('N'))
    $savedPath = $null
    $savedBitmap = $null
    try {
        $null = $saveOverlay.Handle
        Set-Field $saveOverlay '_selectionRect' ([Drawing.Rectangle]::new(0, 0, 400, 120))
        $script:result = $null
        $finished.AddEventHandler($saveOverlay, [Management.Automation.LanguagePrimitives]::ConvertTo(
            { param($capture) $script:result = $capture }, $finished.EventHandlerType))
        $confirm = (Field $saveOverlay '_confirmBtn').GetValue($saveOverlay)
        [Windows.Forms.Control].GetMethod('OnClick', $flags).Invoke($confirm, @([EventArgs]::Empty))
        Wait-Ui { $null -ne $script:result }
        $savedBitmap = (Field $script:result 'FinalBitmap').GetValue($script:result)
        if ((Field $script:result 'Intent').GetValue($script:result).ToString() -ne 'Save') {
            throw 'Confirm did not emit a Save capture.'
        }
        $savePng = $helper.GetType('SelectionHelper.CaptureEngine').GetMethod('SaveBitmapOnly')
        $savedPath = $savePng.Invoke($null, @($savedBitmap, $saveDir))
        if (![IO.File]::Exists($savedPath)) { throw 'Confirm image was not saved as PNG.' }
        $png = [Drawing.Image]::FromFile($savedPath)
        try {
            if ($png.Width -ne 400 -or $png.Height -ne 120) { throw 'Confirm PNG dimensions changed.' }
        } finally {
            $png.Dispose()
        }
        'PASS: ordinary Confirm still routes to Save and produces a PNG at the selected dimensions.'
    } finally {
        if ($savedBitmap) { $savedBitmap.Dispose() }
        if ($savedPath) { [IO.File]::Delete($savedPath) }
        if ([IO.Directory]::Exists($saveDir)) { [IO.Directory]::Delete($saveDir) }
        $saveOverlay.Dispose()
    }

} finally {
    if ($timer) { $timer.Dispose() }
    if ($card) { $card.Dispose() }
    $overlay.Dispose()
    $snap.Dispose()
}
