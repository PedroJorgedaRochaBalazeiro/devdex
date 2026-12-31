# Conversão entre texto simples (subconjunto de Markdown) e ADF, o formato de texto do Jira.

function ConvertTo-AdfInline {
    param([string]$Text)
    foreach ($part in [regex]::Split($Text, '(`[^`]+`|\*\*[^*]+\*\*)')) {
        if (-not $part) { continue }
        if ($part -match '^`([^`]+)`$') { @{ type = 'text'; text = $Matches[1]; marks = @(@{ type = 'code' }) } }
        elseif ($part -match '^\*\*([^*]+)\*\*$') { @{ type = 'text'; text = $Matches[1]; marks = @(@{ type = 'strong' }) } }
        else { @{ type = 'text'; text = $part } }
    }
}

function ConvertTo-AdfBlocks {
    # Aceita parágrafos, listas com "- " ou "1. " e blocos de código com ```.
    param([string]$Text)
    $list = $null
    $code = $null
    foreach ($line in ($Text -split '\r?\n')) {
        if ($null -ne $code) {
            if ($line.Trim() -eq '```') {
                @{ type = 'codeBlock'; content = @(@{ type = 'text'; text = ($code -join "`n") }) }
                $code = $null
            } else { $code += $line }
            continue
        }
        $type = if ($line -match '^\s*-\s+(.+)$') { 'bulletList' } elseif ($line -match '^\s*\d+\.\s+(.+)$') { 'orderedList' } else { $null }
        $item = if ($type) { $Matches[1] } else { $null }
        if ($list -and $list.type -ne $type) { $list; $list = $null }
        if ($type) {
            if (-not $list) { $list = @{ type = $type; content = @() } }
            $list.content += @{ type = 'listItem'; content = @(@{ type = 'paragraph'; content = @(ConvertTo-AdfInline $item) }) }
        }
        elseif ($line.Trim() -match '^```') { $code = @() }
        elseif ($line.Trim()) { @{ type = 'paragraph'; content = @(ConvertTo-AdfInline $line.Trim()) } }
    }
    if ($list) { $list }
    if ($code) { @{ type = 'codeBlock'; content = @(@{ type = 'text'; text = ($code -join "`n") }) } }
}

function ConvertFrom-AdfInline {
    param($Nodes)
    $out = ''
    foreach ($node in @($Nodes)) {
        if ($null -eq $node) { continue }
        switch ($node.type) {
            'text' {
                $text = $node.text
                foreach ($mark in @($node.marks)) {
                    switch ($mark.type) {
                        'code' { $text = "``$text``" }
                        'strong' { $text = "**$text**" }
                        'em' { $text = "*$text*" }
                        'strike' { $text = "~~$text~~" }
                        'link' { $text = "[$text]($($mark.attrs.href))" }
                    }
                }
                $out += $text
            }
            'hardBreak' { $out += "`n" }
            'mention' { $out += '@' + ([string]$node.attrs.text).TrimStart('@') }
            'emoji' { $out += $node.attrs.shortName }
            'inlineCard' { $out += $node.attrs.url }
            'status' { $out += "[$($node.attrs.text)]" }
            'date' { $out += ([DateTimeOffset]::FromUnixTimeMilliseconds([long]$node.attrs.timestamp)).ToString('yyyy-MM-dd') }
            default { $out += ConvertFrom-AdfInline $node.content }
        }
    }
    $out
}

function ConvertFrom-Adf {
    # Devolve Markdown. Tipos desconhecidos mantêm o texto que tiverem.
    param($Node)
    if ($null -eq $Node) { return '' }
    if ($Node -is [string]) { return $Node }
    $blocks = @(foreach ($child in @($Node.content)) {
        if ($null -eq $child) { continue }
        switch ($child.type) {
            'heading' { ('#' * $child.attrs.level) + ' ' + (ConvertFrom-AdfInline $child.content) }
            'paragraph' { ConvertFrom-AdfInline $child.content }
            'codeBlock' { '```' + $child.attrs.language + "`n" + (ConvertFrom-AdfInline $child.content) + "`n" + '```' }
            'rule' { '---' }
            { $_ -in 'bulletList', 'orderedList', 'taskList' } {
                $number = 0
                $items = foreach ($entry in @($child.content)) {
                    $number++
                    $prefix = if ($child.type -eq 'orderedList') { "$number. " }
                        elseif ($child.type -eq 'taskList') { if ($entry.attrs.state -eq 'DONE') { '- [x] ' } else { '- [ ] ' } }
                        else { '- ' }
                    $body = if ($entry.type -eq 'taskItem') { ConvertFrom-AdfInline $entry.content } else { ConvertFrom-Adf $entry }
                    $prefix + ($body -replace '\n+', "`n  ")
                }
                $items -join "`n"
            }
            { $_ -in 'panel', 'blockquote' } { '> ' + ((ConvertFrom-Adf $child) -replace '\n', "`n> ") }
            'table' {
                $first = $true
                $rows = foreach ($row in @($child.content)) {
                    $cells = @(foreach ($cell in @($row.content)) { ((ConvertFrom-Adf $cell) -replace '\s*\n\s*', '<br>') -replace '\|', '\|' })
                    '| ' + ($cells -join ' | ') + ' |'
                    if ($first) { '|' + ('---|' * $cells.Count); $first = $false }
                }
                $rows -join "`n"
            }
            { $_ -in 'mediaSingle', 'mediaGroup' } { '[anexo no Jira]' }
            { $_ -in 'blockCard', 'embedCard' } { $child.attrs.url }
            default { if ($child.type -eq 'text') { ConvertFrom-AdfInline $child } else { ConvertFrom-Adf $child } }
        }
    })
    ($blocks | Where-Object { $_ }) -join "`n`n"
}

function Expand-AdfTemplate {
    # Troca cada parágrafo {{campo}} do modelo pelo conteúdo da secção; o resto do modelo fica intacto.
    param([Parameter(Mandatory)]$Template, [Parameter(Mandatory)]$Sections)
    $content = @(foreach ($node in @($Template.content)) {
        $text = if ($node.type -eq 'paragraph') { ConvertFrom-AdfInline $node.content } else { '' }
        if ($text -match '^\{\{(\w+)\}\}$') {
            $value = [string]$Sections.($Matches[1])
            if (-not $value.Trim()) { $value = 'Não indicado.' }
            ConvertTo-AdfBlocks $value
        }
        elseif ($node.content -and $node.type -eq 'panel') {
            @{ type = $node.type; attrs = $node.attrs; content = (Expand-AdfTemplate $node $Sections).content }
        }
        else { $node }
    })
    @{ type = 'doc'; version = 1; content = $content }
}
