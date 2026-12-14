let () = Printf.printf "%d %s %c %b\n" 42 "str" 'c' true
let () = Printf.printf "%f|%.2f|%5d|%-5s|%05d|100%%\n" 3.14 2.71828 42 "ab" 7
let () = Printf.printf "no args\n"
let () = List.iter (Printf.printf "%d;") [1; 2; 3]
let () = print_newline ()
let () = List.iter (fun (k, v) -> Printf.printf "%s=%d\n" k v) [("a", 1); ("b", 2)]
let log = Printf.printf "[%s] %d\n"
let () = log "x" 1
