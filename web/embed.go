// Package web packs the site into the CredChain app (see launcher/main.go).
package web

import "embed"

//go:embed *.html *.js *.css *.pdf fonts staff vendor
var Files embed.FS
