let s = Printf.sprintf "%d-%s-%.1f" 1 "a" 2.55
let () = print_endline s
let pad n = Printf.sprintf "%03d" n
let () = print_endline (String.concat ":" (List.map pad [1; 22; 333]))
let () = print_endline (Printf.sprintf "%s has %d items" "cart" 3)
