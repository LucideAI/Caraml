let () = print_int (compare 1 2); print_int (compare 2 2); print_int (compare 3 2); print_newline ()
let () = print_int (compare (1, "b") (1, "a")); print_newline ()
let () = print_int (compare [1; 2] [1; 3]); print_newline ()
let () = print_endline (String.concat " " (List.sort compare ["pear"; "apple"; "fig"]))
let () = print_int (max 3 9 + min 3 9); print_endline (max "a" "b")
let sorted = List.sort (fun (_, a) (_, b) -> compare a b) [("x", 3); ("y", 1); ("z", 2)]
let () = print_endline (String.concat "" (List.map fst sorted))
