param(
    [Parameter(Mandatory = $true)]
    [string]$RepoUrl
)

# Push this repository to GitHub over HTTPS.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\push-to-github.ps1 -RepoUrl "https://github.com/<user>/<repo>.git"

if (-not $RepoUrl.StartsWith("https://")) {
    Write-Error "Only HTTPS remote URLs are supported by this helper."
    exit 1
}

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path ".git")) {
    git init
    git add .
    git commit -m "feat: initial release - library seat reservation mini program"
    git branch -M main
}

$existing = git remote get-url origin 2>$null
if ($existing) {
    git remote set-url origin $RepoUrl
} else {
    git remote add origin $RepoUrl
}

Write-Output "Pushing to $RepoUrl"
git push -u origin main
