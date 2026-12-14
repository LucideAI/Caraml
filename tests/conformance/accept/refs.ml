let r = ref 0
let () = r := !r + 5; incr r; incr r; decr r
let () = print_int !r; print_newline ()
let swap a b = let t = !a in a := !b; b := t
let x = ref 1 and y = ref 2
let () = swap x y; print_int !x; print_int !y; print_newline ()
let make_counter () =
  let n = ref 0 in
  fun () -> n := !n + 1; !n
let c1 = make_counter ()
let c2 = make_counter ()
let a = c1 ()
let b = c1 ()
let c = c2 ()
let () = print_int a; print_int b; print_int c; print_newline ()
let alias = r
let () = alias := 100; print_int !r; print_newline ()
let cell = ref [1]
let () = cell := 0 :: !cell; print_int (List.length !cell); print_newline ()
