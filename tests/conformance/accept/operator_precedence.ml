let () = print_int (1 + 2 * 3); print_newline ()
let () = print_int ((1 + 2) * 3); print_newline ()
let () = print_int (10 - 2 - 3); print_newline ()
let () = print_int (2 * 3 mod 4); print_newline ()
let () = print_endline (string_of_bool (1 + 1 = 2 && 2 * 2 = 4 || false))
let () = print_endline (string_of_bool (not true || true))
let l = 1 :: 2 :: [] @ [3]
let () = print_int (List.length l); print_newline ()
let () = print_endline ("a" ^ "b" ^ string_of_int (1 + 2))
let f x = x * 2
let () = print_int (f 2 + f 3); print_newline ()
let () = print_float (2. ** 3. ** 2.); print_newline ()
let () = print_int (if true then 1 else 2 + 10); print_newline ()
let g = fun x -> x + 1
let () = print_int (g 1 * 2); print_newline ()
