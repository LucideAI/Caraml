let rec loop n acc = if n = 0 then acc else loop (n - 1) (acc + 1)
let () = print_int (loop 1000000 0); print_newline ()
let rec build n = if n = 0 then [] else n :: build (n - 1)
let () = print_int (List.length (build 100000)); print_newline ()
