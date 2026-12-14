let r = let x = 1 in let x = x + 1 in x * 2
let () = print_int r; print_newline ()
let y =
  let a = 10 in
  let b = a * 2 in
  let c = a + b in
  c - 1
let () = print_int y; print_newline ()
let x = 5
let f () = x
let x = 6
let () = print_int (f () + x); print_newline ()
