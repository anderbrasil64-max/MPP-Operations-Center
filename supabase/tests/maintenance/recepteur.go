// Récepteur local de test. Aucune redirection ni connexion sortante.
package main

import (
    "io"
    "net/http"
    "os"
    "time"
)

func main() {
    handle := func(w http.ResponseWriter, r *http.Request) {
        p := r.URL.Path
        if r.Method != "POST" { w.WriteHeader(405); return }
        if _, err := io.Copy(io.Discard, http.MaxBytesReader(w, r.Body, 4096)); err != nil {
            w.WriteHeader(400)
            return
        }
        switch {
        case len(p) == 2 && p[1] >= 'a' && p[1] <= 'd':
            // Les quatre tâches sont distinguées par le corps de la réponse.
        case p == "/attente":
            if err := os.WriteFile("/tmp/recu", []byte("1"), 0600); err != nil { panic(err) }
            deadline := time.Now().Add(25*time.Second)
            for {
                if _, err := os.Stat("/tmp/liberer"); err == nil { break }
                if time.Now().After(deadline) { w.WriteHeader(504); return }
                time.Sleep(40*time.Millisecond)
            }
        default:
            w.WriteHeader(404)
            return
        }
        w.WriteHeader(200)
        _, _ = io.WriteString(w, p)
    }
    s := http.Server{Addr:"127.0.0.1:18087", Handler:http.HandlerFunc(handle), ReadHeaderTimeout:2*time.Second}
    if err := s.ListenAndServe(); err != nil { panic(err) }
}
