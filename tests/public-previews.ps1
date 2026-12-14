# Optional read-only check of public catalogue markup. No accounts or quiz submissions.
$ErrorActionPreference = 'Stop'
$dir = Join-Path ([IO.Path]::GetTempPath()) ('nota-preview-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
$sources = @{
    'https://vseosvita.ua/test/kompiuterni-prezentatsii-7-klas-6413865.html' = @(1, 2, 3)
    'https://vseosvita.ua/test/trykutnyk-ta-ioho-elementy-6427157.html' = @(4, 7, 12)
    'https://vseosvita.ua/test/kontrolna-robota-2-obmin-rechovyn-i-peretvorennia-enerhii-10-klas-6424978.html' = @(13)
    'https://vseosvita.ua/test/zvychaini-droby-vidsotky-ta-neskinchenni-periodychni-droby-6-klas-6423485.html' = @(16)
    'https://vseosvita.ua/test/pidsumkovyi-test-z-metodyky-yads-6422105.html' = @(8, 17)
    'https://vseosvita.ua/test/alhebra-7-nush-mnozhennia-odnochlena-na-mnohochlen-matematychnyi-konstruktor-6425883.html' = @(18)
    'https://vseosvita.ua/test/suchasni-tekhnolohii-etnodyzain-ta-ozdoblennia-vyrobiv-dekoratyvno-uzhytkovoho-mystetstva-6427138.html' = @(5)
    'https://vseosvita.ua/test/nemetaly-hidrohen-khloryd-i-khlorydna-kyslota-6426607.html' = @(6)
}
foreach ($url in $sources.Keys) {
    $html = (Invoke-WebRequest -UseBasicParsing -Uri $url).Content
    foreach ($id in $sources[$url]) {
        $pattern = '(?s)<div id="q-\d+" class="vr-quest [^>]*data-quest_type="' + $id + '".*?(?=<div id="vr-quest-anchor-|<div id="vr-description_end-container"|</section>|$)'
        $sample = [regex]::Match($html, $pattern)
        if (!$sample.Success) { throw "Missing type $id at $url" }
        Set-Content -LiteralPath (Join-Path $dir "$id.html") -Value $sample.Value -Encoding UTF8
    }
}
$page = Invoke-WebRequest -UseBasicParsing -Uri 'https://naurok.com.ua/test/i-franko-soychine-krilo-4053531.html'
$article = [regex]::Matches($page.Content, '(?s)<article class="tb-single-q"[^>]*>.*?</article>') |
    Where-Object { $_.Value.Contains('tb-single-marker is-check') } | Select-Object -First 1
if (!$article) { throw 'Missing multiple choice example at Naurok' }
Set-Content -LiteralPath (Join-Path $dir 'naurok.html') -Value $article.Value -Encoding UTF8
$env:NOTA_PREVIEWS = $dir
Write-Output "Preview fixtures ready in $dir"
