let sign n = if n > 0 then "pos" else if n < 0 then "neg" else "zero"
let () = print_endline (sign 3); print_endline (sign (-3)); print_endline (sign 0)
let () = if 1 < 2 then print_endline "yes"
let n = (if true then 1 else 2) + 10
let () = print_int n; print_newline ()
