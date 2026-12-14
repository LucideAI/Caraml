let f = function `A -> 1 | `B n -> n
let () = print_int (f `A + f (`B 5)); print_newline ()
