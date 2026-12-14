let () = if false then print_string "a"; print_string "b"; print_newline ()
let f x = print_int x; print_newline (); x + 1
let () = print_int (f 1); print_newline ()
let () =
  let r = ref 0 in
  r := 1; r := !r + 1;
  print_int !r; print_newline ()
let () = begin print_string "x"; print_string "y" end; print_newline ()
let () = (print_string "p"; print_string "q"); print_newline ()
