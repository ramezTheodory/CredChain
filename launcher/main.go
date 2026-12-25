// CredChain launcher: one file that needs nothing installed.
// It serves the bundled site to this computer only and opens it in the normal browser,
// because wallets such as MetaMask only work there and only on http:// pages.
package main

import (
	"fmt"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	"credchain/web"
)

const firstPort = 5173

func main() {
	// Set these ourselves: on Windows, Go reads them from the registry, where .js is
	// sometimes registered as text/plain, and then browsers refuse to run the site.
	mime.AddExtensionType(".js", "text/javascript; charset=utf-8")
	mime.AddExtensionType(".css", "text/css; charset=utf-8")
	mime.AddExtensionType(".html", "text/html; charset=utf-8")
	mime.AddExtensionType(".pdf", "application/pdf")
	mime.AddExtensionType(".woff2", "font/woff2")

	listener, port, err := listen()
	if err != nil {
		fmt.Println("Could not start CredChain:", err)
		fmt.Println("Press Enter to close.")
		fmt.Scanln()
		os.Exit(1)
	}

	url := fmt.Sprintf("http://localhost:%d/?chain=sepolia", port)
	fmt.Println()
	fmt.Println("  CredChain is running.")
	fmt.Println()
	fmt.Println("  Website:       " + url)
	fmt.Printf("  Staff portal:  http://localhost:%d/staff/\n", port)
	fmt.Println()
	fmt.Println("  Keep this window open while you use the site. Close it to stop.")
	fmt.Println()
	openBrowser(url)

	files := http.FileServerFS(web.Files)
	err = http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY") // no other site may show this one inside itself
		files.ServeHTTP(w, r)
	}))
	fmt.Println("CredChain stopped:", err)
}

// listen binds to this computer only (never the network), on the first free port.
func listen() (net.Listener, int, error) {
	var lastErr error
	for port := firstPort; port < firstPort+20; port++ {
		l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			return l, port, nil
		}
		lastErr = err
	}
	return nil, 0, lastErr
}

func openBrowser(url string) {
	if os.Getenv("NO_OPEN") != "" {
		return
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "rundll32.exe"), "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("/usr/bin/open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	if err := cmd.Start(); err != nil {
		fmt.Println("  Open the website address above in your browser.")
	}
}
