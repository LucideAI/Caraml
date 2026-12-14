let () = assert (1 + 1 = 2)
let f x = assert (x > 0); x * 2
let () = print_int (f 3); print_newline ()
let () = print_endline (try assert false with Assert_failure _ -> "failed")
