exception Negative of int
exception Empty
let check n = if n < 0 then raise (Negative n) else n
let () = print_int (try check (-3) with Negative n -> -n); print_newline ()
let () = print_endline (try failwith "boom" with Failure s -> s)
let pop = function [] -> raise Empty | x :: _ -> x
let () = print_int (try pop [] with Empty -> 0); print_newline ()
let () = print_endline (try invalid_arg "bad" with Invalid_argument s -> "inv:" ^ s)
let f x = try if x = 0 then raise Not_found else x with Not_found -> -1
let () = print_int (f 0); print_int (f 5); print_newline ()
let g () = try (try raise Empty with Negative _ -> 1) with Empty -> 2
let () = print_int (g ()); print_newline ()
let h () = try raise Exit with _ -> 3
let () = print_int (h ()); print_newline ()
let r = try let _ = check (-1) in "no" with Negative _ | Empty -> "caught"
let () = print_endline r
