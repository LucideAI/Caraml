let l = lazy (print_string "computed "; 1 + 2)
let () = print_int (Lazy.force l + Lazy.force l); print_newline ()
